import assert from "node:assert/strict";
import test from "node:test";

import { PAUSED_SITE_HTML, pauseHostedSite, pausedSiteFiles, resumeHostedSite } from "../src/lib/hosting-pause.ts";
import { setProjectPauseMarker, pausedMarkerKey } from "../src/lib/project-pause-marker.ts";

function site(overrides = {}) {
  return {
    id: "site-1",
    organization_id: "org-1",
    provider_project_name: "afu-site-1",
    provider_account_id: "account-1",
    production_branch: "main",
    runtime: "static",
    paused_at: "2026-12-28T10:00:00.000Z",
    serving_paused_at: null,
    ...overrides,
  };
}

/** Records the writes a pause would make, so the guard can be checked without Cloudflare. */
function fakeDb() {
  const writes = [];
  return {
    writes,
    updateHostingProject: async (id, organizationId, data) => {
      writes.push({ id, organizationId, data });
      return { id, ...data };
    },
    getHostingDeployments: async () => [
      { environment: "preview", status: "ready", provider_deployment_id: "preview-1" },
      { environment: "production", status: "ready", provider_deployment_id: "production-1" },
    ],
  };
}

test("a paused site answers with the paused page, not its content", () => {
  const files = pausedSiteFiles();
  assert.equal(files.length, 1);
  assert.equal(files[0].path, "index.html");

  const html = new TextDecoder().decode(files[0].content);
  assert.equal(html, PAUSED_SITE_HTML);
  assert.match(html, /This site is paused/);
  assert.match(html, /resumed from the AfuCloud dashboard/);
});

test("a billing pause says why the site stopped instead of blaming the owner", () => {
  const decode = reason => new TextDecoder().decode(pausedSiteFiles(reason)[0].content);

  const overLimit = decode("plan_limit");
  assert.match(overLimit, /beyond the number of sites the account's hosting plan keeps active/);
  assert.match(overLimit, /AfuCloud paused it/);
  assert.doesNotMatch(overLimit, /owner paused this site/);

  assert.match(decode("plan_expired"), /plan that covered this site has ended/);
  assert.match(decode("usage_limit"), /over its storage allowance/);

  // Only a pause a person made by hand blames the owner.
  assert.match(decode("manual"), /The owner paused this site on AfuCloud/);
});

test("the paused page carries AfuCloud's real product footer", () => {
  const html = new TextDecoder().decode(pausedSiteFiles("plan_expired")[0].content);

  assert.match(html, /https:\/\/cloud\.afuchat\.com\/docs/);
  assert.match(html, /https:\/\/www\.afuchat\.com\//);
  assert.match(html, /https:\/\/engagera\.afuchat\.com\//);
  assert.match(html, /https:\/\/email\.afuchat\.com\//);
  assert.match(html, /AfuChat Technologies Limited/);
  assert.match(html, /legal\/privacy/);
});

test("an active site is never taken down", async () => {
  const db = fakeDb();
  await pauseHostedSite({}, db, site({ paused_at: null }));
  assert.deepEqual(db.writes, [], "a site that is not paused keeps serving");
});

test("a site already taken down is not published again", async () => {
  const db = fakeDb();
  await pauseHostedSite({}, db, site({ serving_paused_at: "2026-12-28T10:05:00.000Z" }));
  assert.deepEqual(db.writes, [], "the paused page is only published once per pause");
});

test("resuming a site that was never taken down changes nothing", async () => {
  const db = fakeDb();
  await resumeHostedSite({}, db, site({ paused_at: null, serving_paused_at: null }));
  assert.deepEqual(db.writes, [], "a site that kept serving needs no rollback");
});

test("the CDN marker is written beside the project's images", () => {
  // The API worker writes the marker and the CDN worker reads it, so both have
  // to agree on the key even though they never share code.
  assert.equal(pausedMarkerKey("project-1"), "paused/project-1.json");
  assert.match(pausedMarkerKey("project-1"), /^paused\/[^/]+\.json$/);
});

test("a missing bucket credential never fails a pause", async () => {
  // The pause is stored in the database already; a CDN marker that cannot be
  // written only leaves the images serving until the next attempt.
  await setProjectPauseMarker({ CLOUDFLARE_ACCOUNT_ID: "account", R2_BUCKET_NAME: "bucket" }, "project-1", true);
});
