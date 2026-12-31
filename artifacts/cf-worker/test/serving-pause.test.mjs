import assert from "node:assert/strict";
import test from "node:test";

import { pauseHostedSite, resumeHostedSite, restoreUnpausedSites } from "../src/lib/hosting-pause.ts";
import { pausedSiteFiles } from "../src/lib/paused-page.ts";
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

/**
 * The page's words, with the embedded illustration left out: the picture's own
 * bytes are not copy, and any word can turn up inside an encoded image by
 * chance, which would make a wording check fail for no reason.
 */
function pageCopy(html) {
  return html.replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/gi, "data:image/png;base64,");
}

test("a paused site answers with the paused page, not its content", () => {
  const files = pausedSiteFiles({ contactEmail: "owner@example.com", projectId: "11111111-2222-3333-4444-555555555555" });
  assert.deepEqual(files.map(file => file.path), ["index.html", "_headers"]);

  const html = new TextDecoder().decode(files[0].content);
  // The illustration is decorative and travels inside the page, so a paused site
  // shows it even when the dashboard does not answer.
  assert.match(html, /class="hero-art-image"\s+src="data:image\/webp;base64,[A-Za-z0-9+/=]+"/);
  assert.match(html, /class="hero-art-image"[\s\S]*?alt=""/);
  assert.match(html, /This website is temporarily unavailable\./);
  assert.match(html, /This website has been paused, so it can't be shown right now\./);
  assert.match(html, /class="actions"/);
  // Search engines are kept off the page, and it is not cached as the site.
  assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/);
  const headers = new TextDecoder().decode(files[1].content);
  assert.match(headers, /X-Robots-Tag: noindex, nofollow/);
});

test("the page never says who paused the site or why", () => {
  // A manual pause and a billing pause have to be indistinguishable, so the page
  // is built from the same inputs for both and never carries the stored reason.
  const html = new TextDecoder().decode(
    pausedSiteFiles({ contactEmail: "owner@example.com", projectId: "11111111-2222-3333-4444-555555555555" })[0].content,
  );

  for (const leak of [
    /manual/i,
    /plan_expired/,
    /plan_limit/,
    /usage_limit/,
    /billing/i,
    /subscription/i,
    /payment/i,
    /invoice/i,
    /expired/i,
    /downgrad/i,
    /upgrade/i,
    /quota/i,
    /unpaid/i,
    /fees/i,
    /storage/i,
  ]) {
    assert.doesNotMatch(pageCopy(html), leak, `the paused page must not disclose ${leak}`);
  }
});

test("a visitor can contact the site's owner, and only when there is an address", () => {
  const withContact = new TextDecoder().decode(pausedSiteFiles({ contactEmail: "owner@example.com" })[0].content);
  assert.match(withContact, /href="mailto:owner@example\.com\?subject=Website%20enquiry"[^>]*>Contact the site owner</);

  // No address, no broken link: the action simply is not there.
  const withoutContact = new TextDecoder().decode(pausedSiteFiles()[0].content);
  assert.doesNotMatch(withoutContact, /mailto:/);
  assert.doesNotMatch(withoutContact, /Contact the site owner/);

  // Anything that is not an address is dropped rather than rendered.
  const unsafe = new TextDecoder().decode(pausedSiteFiles({ contactEmail: 'x"><script>' })[0].content);
  assert.doesNotMatch(unsafe, /<script>/);
  assert.doesNotMatch(unsafe, /mailto:/);
});

test("the owner is sent to their site's hosting panel after signing in", () => {
  const projectId = "11111111-2222-3333-4444-555555555555";
  const html = new TextDecoder().decode(pausedSiteFiles({ projectId })[0].content);

  assert.match(html, /Restore this website/);
  const expected = `https://cloud.afuchat.com/login?returnTo=${encodeURIComponent(`/hosting?project=${projectId}`)}`;
  assert.ok(html.includes(`href="${expected}"`), "the sign-in carries the site");

  // Without a site the sign-in still works, it just cannot open one.
  const generic = new TextDecoder().decode(pausedSiteFiles()[0].content);
  assert.match(generic, /href="https:\/\/cloud\.afuchat\.com\/login"/);
});

test("the paused page carries AfuCloud branding and its footer", () => {
  const html = pageCopy(new TextDecoder().decode(pausedSiteFiles()[0].content));

  // Branding lives in the footer only: the illustration opens the page, under
  // a warning that says the site is paused.
  assert.doesNotMatch(html, /<header/, "the page has no header");
  assert.match(html, /class="warning"[\s\S]*?Website paused/);
  // Flat layout: no rules or card surfaces between the sections.
  assert.doesNotMatch(html, /border-top|border-bottom|box-shadow/, "the page carries no dividing rules or card surfaces");
  // A one-off entrance, switched off for readers who reduce motion.
  assert.match(html, /@keyframes page-rise/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{/);
  assert.match(html, /class="footer-brand"/);
  assert.match(html, /fill="#07965B"/);
  // The page never explains the platform behind the site: no hosting, no
  // infrastructure, no "powered by" line telling a visitor how it works.
  assert.doesNotMatch(html, /infrastructure/i);
  assert.doesNotMatch(html, /powered by/i);
  // No headings, no explanation columns: the page is type, art and two actions.
  assert.doesNotMatch(html, /<h2/);
  assert.doesNotMatch(html, /<h3/);
  // Nothing from the paused site itself, and no internal error text. The image's
  // own error handler is markup, not a message, so it is not what this checks.
  assert.doesNotMatch(html.replace(/onerror="this\.remove\(\)"/g, ""), /Traceback|stack|error|exception/i);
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

  const db = {
    ...fakeDb(),
    // The owner's sign-up address is what the page offers as the contact.
    getUserById: async () => ({ email: "owner@example.com" }),
  };
  try {
    await pauseHostedSite(
      { CLOUDFLARE_API_TOKEN: "token", CLOUDFLARE_ACCOUNT_ID: "42e79186125e8ff83e51f15816e074de" },
      db,
      site({
        id: "11111111-2222-3333-4444-555555555555",
        user_id: "user-1",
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
  assert.match(module, /This website is temporarily unavailable/);
  // The billing reason is stored on the row, never published with the page. The
  // illustration's bytes are left out: they are a picture, not copy, and any
  // word can turn up inside an encoded image by chance.
  assert.doesNotMatch(pageCopy(module), /plan_limit|billing|plan|upgrade/i);
  // A temporarily unavailable site answers 503 and stays out of search results.
  assert.match(module, /status: 503/);
  assert.match(module, /"retry-after": "3600"/);
  assert.match(module, /"x-robots-tag": "noindex, nofollow"/);
  // The page offers the owner's address and the site to restore.
  assert.match(module, /mailto:owner@example\.com/);
  assert.match(module, /hosting%3Fproject%3D11111111-2222-3333-4444-555555555555/);
});

test("resuming a Worker site deploys the version from before the pause", async () => {
  // The paused page replaced the site's code, so a resume has to deploy the
  // version Cloudflare kept instead of waiting for a rebuild.
  const originalFetch = globalThis.fetch;
  const requests = [];
  const bodies = [];
  // Cloudflare puts a deployed version in front of traffic, so the mock does too.
  let servingVersion = "11111111-1111-1111-1111-111111111111";
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    requests.push(`${method} ${url}`);
    if (method === "POST" && url.includes("/deployments")) {
      const body = JSON.parse(init.body);
      bodies.push(body);
      servingVersion = body.versions?.[0]?.version_id ?? servingVersion;
    }
    const reply = result =>
      new Response(JSON.stringify({ success: true, result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (url.includes("/deployments") && method === "GET") {
      return reply({
        deployments: [
          { id: "deployment-current", versions: [{ version_id: servingVersion, percentage: 100 }] },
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
  let servingVersion = "11111111-1111-1111-1111-111111111111";
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    requests.push(`${method} ${url}`);
    const reply = result =>
      new Response(JSON.stringify({ success: true, result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (url.includes("/deployments") && method === "POST") {
      const body = JSON.parse(init.body);
      servingVersion = body.versions?.[0]?.version_id ?? servingVersion;
      return reply({ id: "deployment-restored" });
    }
    if (url.includes("/deployments") && method === "GET") {
      return reply({
        deployments: [
          { id: "deployment-current", versions: [{ version_id: servingVersion, percentage: 100 }] },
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

test("resuming a Pages site brings it back even when no deployment was recorded", async () => {
  // The reported failure: the dashboard showed the site resumed while it still
  // answered with the paused page, because the rollback found nothing to roll
  // back to and the resume was recorded as done anyway. Cloudflare still holds
  // the site's own deployment, so that is what a resume rolls back to.
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url}`);
    const reply = result =>
      new Response(JSON.stringify({ success: true, result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (method === "GET" && url.includes("/deployments")) {
      const deployments = [
        { id: "paused-page", environment: "production", deployment_trigger: { type: "ad_hoc", metadata: { commit_message: "AfuCloud: paused website page" } } },
        { id: "site-live", environment: "production", deployment_trigger: { type: "ad_hoc", metadata: { commit_message: "Deploy from AfuCloud" } } },
      ];
      // A rollback puts the site's deployment back in front of traffic.
      const rolledBack = calls.some(call => call.includes("/rollback"));
      return reply(rolledBack
        ? [{ id: "rollback-1", environment: "production", deployment_trigger: { type: "ad_hoc", metadata: { commit_message: "Deploy from AfuCloud" } } }, ...deployments]
        : deployments);
    }
    if (method === "POST" && url.includes("/rollback")) return reply({ id: "rollback-1" });
    return reply({});
  };
  const writes = [];
  const db = {
    updateHostingProject: async (id, organizationId, data) => {
      writes.push({ id, organizationId, data });
      return { id, ...data };
    },
    getHostingDeployments: async () => [],
  };
  let restored;
  try {
    restored = await resumeHostedSite(
      {
        CLOUDFLARE_API_TOKEN: "token",
        CLOUDFLARE_ACCOUNT_ID: "42e79186125e8ff83e51f15816e074de",
      },
      db,
      site({
        runtime: "static",
        serving_paused_at: "2026-12-28T10:05:00.000Z",
        paused_pages_deployment_id: "paused-page",
        provider_account_id: "42e79186125e8ff83e51f15816e074de",
      }),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(restored, true, "the resume reports that the site is back");
  assert.ok(
    calls.some(call => call.includes("/deployments/site-live/rollback")),
    "the site's own deployment is the one rolled back to, never the paused page",
  );
  assert.equal(writes.at(-1)?.data.serving_paused_at, null, "only a restored site is recorded as serving again");
});

test("a resume that cannot bring the site back leaves it marked so it is retried", async () => {
  // Nothing to restore from: the site must keep saying it serves the paused
  // page, so the next attempt puts it back instead of it staying paused for
  // good behind a dashboard that says otherwise.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    const reply = result =>
      new Response(JSON.stringify({ success: true, result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (method === "GET" && url.includes("/deployments")) {
      return reply([{ id: "paused-page", environment: "production" }]);
    }
    return reply({});
  };
  const writes = [];
  const db = {
    updateHostingProject: async (id, organizationId, data) => {
      writes.push({ id, organizationId, data });
      return { id, ...data };
    },
    getHostingDeployments: async () => [],
  };
  let restored;
  try {
    restored = await resumeHostedSite(
      {
        CLOUDFLARE_API_TOKEN: "token",
        CLOUDFLARE_ACCOUNT_ID: "42e79186125e8ff83e51f15816e074de",
      },
      db,
      site({
        runtime: "static",
        serving_paused_at: "2026-12-28T10:05:00.000Z",
        paused_pages_deployment_id: "paused-page",
        provider_account_id: "42e79186125e8ff83e51f15816e074de",
      }),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(restored, false, "the resume reports that the site is not back yet");
  assert.deepEqual(writes, [], "the site stays marked as serving the paused page for the next attempt");
});

test("a site that is active but still shows the paused page is put back on the next load", async () => {
  // The reported symptom: the dashboard said the site was resumed and it kept
  // answering with the paused page. Opening the dashboard now retries the
  // restore instead of leaving it to a second pause and resume.
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url}`);
    const reply = result =>
      new Response(JSON.stringify({ success: true, result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (method === "GET" && url.includes("/deployments")) {
      const deployments = [
        { id: "paused-page", environment: "production", deployment_trigger: { type: "ad_hoc", metadata: { commit_message: "AfuCloud: paused website page" } } },
        { id: "site-live", environment: "production", deployment_trigger: { type: "ad_hoc", metadata: { commit_message: "Deploy from AfuCloud" } } },
      ];
      // A rollback puts the site's deployment back in front of traffic.
      const rolledBack = calls.some(call => call.includes("/rollback"));
      return reply(rolledBack
        ? [{ id: "rollback-1", environment: "production", deployment_trigger: { type: "ad_hoc", metadata: { commit_message: "Deploy from AfuCloud" } } }, ...deployments]
        : deployments);
    }
    if (method === "POST" && url.includes("/rollback")) return reply({ id: "rollback-1" });
    return reply({});
  };
  const writes = [];
  const db = {
    updateHostingProject: async (id, organizationId, data) => {
      writes.push({ id, organizationId, data });
      return { id, ...data };
    },
    getHostingDeployments: async () => [],
    getHostingProject: async id => site({
      id,
      runtime: "static",
      paused_at: null,
      serving_paused_at: "2026-12-29T09:00:00.000Z",
      paused_pages_deployment_id: "paused-page",
      provider_account_id: "42e79186125e8ff83e51f15816e074de",
    }),
  };
  let restored;
  try {
    restored = await restoreUnpausedSites(
      {
        CLOUDFLARE_API_TOKEN: "token",
        CLOUDFLARE_ACCOUNT_ID: "42e79186125e8ff83e51f15816e074de",
      },
      db,
      [
        { id: "site-stuck-1", organization_id: "org-1", paused_at: null, serving_paused_at: "2026-12-29T09:00:00.000Z" },
        { id: "site-serving-1", organization_id: "org-1", paused_at: null, serving_paused_at: null },
        { id: "site-paused-1", organization_id: "org-1", paused_at: "2026-12-29T09:00:00.000Z", serving_paused_at: "2026-12-29T09:00:00.000Z" },
      ],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(restored, 1, "only the site that is active but still paused is put back");
  assert.ok(
    calls.some(call => call.includes("/deployments/site-live/rollback")),
    "the site's own deployment is restored",
  );
  assert.equal(writes.at(-1)?.data.serving_paused_at, null, "the site is recorded as serving again");
});

test("a paused VPS site swaps its Caddy route instead of redeploying", async () => {
  // The site runs on AfuCloud's own server, so it is paused by pointing Caddy at
  // the same paused page: its container is never rebuilt, stopped or redeployed.
  const originalFetch = globalThis.fetch;
  const requests = [];
  let body = null;
  globalThis.fetch = async (input, init = {}) => {
    requests.push(`${(init.method ?? "GET").toUpperCase()} ${String(input)}`);
    body = JSON.parse(String(init.body ?? "{}"));
    return new Response(JSON.stringify({ paused: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const db = {
    ...fakeDb(),
    getUserById: async () => ({ email: "owner@example.com" }),
  };
  try {
    await pauseHostedSite(
      { VPS_RUNNER_URL: "https://runner.example.com", VPS_RUNNER_TOKEN: "runner-token" },
      db,
      site({
        id: "11111111-2222-3333-4444-555555555555",
        user_id: "user-1",
        provider: "vps",
        runtime: "node",
        pause_reason: "manual",
      }),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.deepEqual(requests, ["POST https://runner.example.com/pause"]);
  assert.equal(body.projectName, "afu-site-1");
  // The page the runner serves is the one every paused site answers with.
  assert.match(body.html, /This website is temporarily unavailable\./);
  assert.match(body.html, /hosting%3Fproject%3D11111111-2222-3333-4444-555555555555/);
  assert.deepEqual(
    db.writes.map(write => write.data),
    [{ serving_paused_at: db.writes[0].data.serving_paused_at }],
    "the site is recorded as serving the paused page",
  );
});

test("a VPS pause the server could not take leaves the site serving", async () => {
  // The row says paused, but the site was never taken down, so it must not be
  // recorded as answering with the paused page: the next attempt retries it.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "This site's route could not be read, so it cannot be paused yet." }), {
      status: 502,
      headers: { "content-type": "application/json" },
    });
  const db = fakeDb();
  try {
    await pauseHostedSite(
      { VPS_RUNNER_URL: "https://runner.example.com", VPS_RUNNER_TOKEN: "runner-token" },
      db,
      site({ provider: "vps", runtime: "static", pause_reason: "manual" }),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(db.writes, [], "the site keeps serving until the pause actually takes");
});

test("resuming a VPS site points Caddy back at its container", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    requests.push(`${(init.method ?? "GET").toUpperCase()} ${String(input)}`);
    return new Response(JSON.stringify({ resumed: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const db = fakeDb();
  let restored;
  try {
    restored = await resumeHostedSite(
      { VPS_RUNNER_URL: "https://runner.example.com", VPS_RUNNER_TOKEN: "runner-token" },
      db,
      site({ provider: "vps", runtime: "node", serving_paused_at: "2026-12-28T10:05:00.000Z" }),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.equal(restored, true);
  assert.deepEqual(requests, ["POST https://runner.example.com/resume"]);
  assert.equal(db.writes.at(-1)?.data.serving_paused_at, null, "the site is recorded as serving again");
});

test("a VPS site whose server is not connected is not reported as paused", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    return new Response("{}", { status: 200 });
  };
  const db = fakeDb();
  try {
    await pauseHostedSite({}, db, site({ provider: "vps", runtime: "static", pause_reason: "manual" }));
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(called, false, "nothing is called without a connected server");
  assert.deepEqual(db.writes, [], "the site keeps serving and the pause is retried later");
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
