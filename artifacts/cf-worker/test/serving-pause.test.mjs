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
    getHostingDomains: async () => [{ id: "dom-1", hostname: "site.example.com" }],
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

test("a billing pause blames the unpaid hosting fees, not the owner or a quota", () => {
  const decode = reason => new TextDecoder().decode(pausedSiteFiles(reason)[0].content);

  for (const reason of ["plan_expired", "plan_limit", "usage_limit"]) {
    const html = decode(reason);
    assert.match(html, /hosting fees that keep it online are not paid/);
    assert.doesNotMatch(html, /owner paused this site/);
    // The visitor is told to contact the developer, the developer to upgrade.
    assert.match(html, /If you are the client or customer:[\s\S]*contact the developer/);
    assert.match(html, /If you are the developer:[\s\S]*renew or upgrade to a paid hosting plan/);
  }

  assert.match(decode("plan_expired"), /hosting plan that paid for this site ended and was not renewed/);
  assert.match(decode("plan_limit"), /does not cover every site it hosts/);
  assert.match(decode("usage_limit"), /more storage than its hosting plan pays for/);

  // Only a pause a person made by hand blames the owner, and it has no billing steps.
  const manual = decode("manual");
  assert.match(manual, /The owner paused this site on AfuCloud/);
  assert.doesNotMatch(manual, /What happens next/);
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

test("a paused Worker site keeps its DNS and answers with the paused page", async () => {
  // Pausing must never remove a hostname or DNS record: every address of the
  // site has to answer with the paused page instead of failing.
  const originalFetch = globalThis.fetch;
  const requests = [];
  let uploaded = null;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    requests.push(`${method} ${url}`);
    if (method === "PUT" && url.includes("/workers/scripts/")) {
      uploaded = { url, body: init.body };
    }
    const result = method === "GET" && url.includes("/deployments")
      ? { deployments: [{ id: "deployment-site", versions: [{ version_id: "44444444-4444-4444-4444-444444444444", percentage: 100 }] }] }
      : {};
    return new Response(JSON.stringify({ success: true, result }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const db = fakeDb();
  try {
    await pauseHostedSite(
      { CLOUDFLARE_API_TOKEN: "token", CLOUDFLARE_ACCOUNT_ID: "42e79186125e8ff83e51f15816e074de" },
      db,
      site({
        runtime: "worker",
        pause_reason: "plan_limit",
        platform_hostname: "preview-afu-site-1.afuchat.com",
        provider_account_id: "42e79186125e8ff83e51f15816e074de",
      }),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(requests.filter(request => request.startsWith("DELETE")).length, 0, "no hostname is detached");
  assert.equal(
    requests.filter(request => request.includes("/dns_records") || request.includes("/workers/domains")).length,
    0,
    "no DNS record or Worker domain is touched",
  );
  assert.deepEqual(
    db.writes.map(write => write.data),
    [
      {
        serving_paused_at: db.writes[0].data.serving_paused_at,
        paused_worker_version_id: "44444444-4444-4444-4444-444444444444",
      },
    ],
    "the version that was live is recorded, so a resume deploys it back",
  );
  assert.ok(uploaded, "the site's own Worker serves the paused page");
  assert.match(uploaded.url, /\/workers\/scripts\/afu-site-1$/);
  const module = await uploaded.body.get("worker.js").text();
  assert.match(module, /This site is paused/);
  assert.match(module, /hosting fees that keep it online are not paid/);
});

test("resuming a Worker site deploys the version from before the pause", async () => {
  // The paused page replaced the site's code, so a resume has to deploy the
  // version Cloudflare kept instead of waiting for a rebuild.
  const originalFetch = globalThis.fetch;
  const requests = [];
  const bodies = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    requests.push(`${method} ${url}`);
    if (method === "POST" && url.includes("/deployments")) bodies.push(JSON.parse(init.body));
    const reply = result =>
      new Response(JSON.stringify({ success: true, result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (url.includes("/deployments") && method === "GET") {
      return reply({
        deployments: [
          { id: "deployment-paused-2", versions: [{ version_id: "11111111-1111-1111-1111-111111111111", percentage: 100 }] },
          { id: "deployment-paused-1", versions: [{ version_id: "22222222-2222-2222-2222-222222222222", percentage: 100 }] },
          { id: "deployment-site", versions: [{ version_id: "99999999-9999-9999-9999-999999999999", percentage: 100 }] },
        ],
      });
    }
    if (url.includes("/zones?")) return reply([{ id: "zone-1", name: "afuchat.com" }]);
    if (url.includes("/workers/domains") && method === "GET") return reply([]);
    if (url.includes("/workers/domains") && method === "PUT") {
      const body = JSON.parse(init.body);
      return reply({ id: `domain-${body.hostname}`, hostname: body.hostname });
    }
    return reply({});
  };

  const db = {
    updateHostingProject: async () => ({}),
    getHostingDomains: async () => [],
    updateHostingDomain: async () => ({}),
  };
  try {
    await resumeHostedSite(
      {
        CLOUDFLARE_API_TOKEN: "token",
        CLOUDFLARE_ACCOUNT_ID: "42e79186125e8ff83e51f15816e074de",
        AFU_HOSTING_CNAME_DOMAIN: "afuchat.com",
      },
      db,
      site({
        runtime: "worker",
        serving_paused_at: "2026-12-28T10:05:00.000Z",
        paused_worker_version_id: "33333333-3333-3333-3333-333333333333",
        provider_account_id: "42e79186125e8ff83e51f15816e074de",
      }),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(
    bodies,
    [{ strategy: "percentage", versions: [{ version_id: "33333333-3333-3333-3333-333333333333", percentage: 100 }] }],
    "the recorded version is deployed again, not one of the paused pages",
  );
});

test("resuming a Worker site attaches the customer's domains again", async () => {
  // A pause detaches every hostname of a Worker site, so a resume that only puts
  // the platform address back leaves the site unreachable on its own domain.
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    requests.push(`${method} ${url}`);
    const reply = result =>
      new Response(JSON.stringify({ success: true, result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (url.includes("/deployments") && method === "GET") {
      return reply({
        deployments: [
          { id: "deployment-paused", versions: [{ version_id: "11111111-1111-1111-1111-111111111111", percentage: 100 }] },
          { id: "deployment-site", versions: [{ version_id: "22222222-2222-2222-2222-222222222222", percentage: 100 }] },
        ],
      });
    }
    if (url.includes("/zones?")) return reply([{ id: "zone-1", name: "afuchat.com" }]);
    if (url.includes("/workers/domains") && method === "GET") return reply([]);
    if (url.includes("/workers/domains") && method === "PUT") {
      const body = JSON.parse(init.body);
      return reply({ id: `domain-${body.hostname}`, hostname: body.hostname });
    }
    return reply({});
  };

  const domainWrites = [];
  const db = {
    updateHostingProject: async () => ({}),
    getHostingDomains: async () => [
      { id: "dom-1", hostname: "cloud.example.com", provider_domain_id: "detached-by-pause" },
    ],
    updateHostingDomain: async (id, organizationId, data) => {
      domainWrites.push({ id, ...data });
      return { id, ...data };
    },
  };
  const env = {
    CLOUDFLARE_API_TOKEN: "token",
    CLOUDFLARE_ACCOUNT_ID: "42e79186125e8ff83e51f15816e074de",
    AFU_HOSTING_CNAME_DOMAIN: "afuchat.com",
  };
  try {
    await resumeHostedSite(
      env,
      db,
      site({
        runtime: "worker",
        serving_paused_at: "2026-12-28T10:05:00.000Z",
        provider_account_id: "42e79186125e8ff83e51f15816e074de",
      }),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  const attached = requests.filter(r => r.startsWith("PUT") && r.includes("/workers/domains"));
  assert.equal(attached.length, 2, "the platform address and the customer domain are both attached");
  assert.deepEqual(
    domainWrites.map(write => [write.id, write.verification_status]),
    [["dom-1", "verified"]],
    "the customer domain is recorded as serving again",
  );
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
