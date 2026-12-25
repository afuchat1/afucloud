import assert from "node:assert/strict";
import test from "node:test";
import { finalizeRunnerDeployment } from "../src/lib/hosting-jobs.ts";

const PLATFORM_URL = "https://preview-demo-site-abc123.afuchat.com";
const DEPLOYMENT_URL = "https://demo-site-abc123.example.workers.dev";

/**
 * Answers the site addresses with the given status and every Cloudflare API
 * call with an empty successful result, so a test never reaches the network.
 */
function stubFetch(addressStatuses) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const status = addressStatuses[String(url)];
    if (status === undefined) {
      return new Response(JSON.stringify({ success: true, result: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(null, { status });
  };
  return {
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function fakeDb(updates) {
  const deployment = {
    id: "dep-123",
    organization_id: "org-456",
    project_id: "project-789",
    status: "deploying",
    environment: "production",
    deployment_url: DEPLOYMENT_URL,
    started_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
  };
  const project = {
    id: "project-789",
    organization_id: "org-456",
    runtime: "worker",
    provider_account_id: "42e79186125e8ff83e51f15816e074de",
    provider_project_name: "afu-demo-site-abc123",
    production_branch: "main",
  };
  return {
    getHostingDeployment: async () => deployment,
    getHostingProject: async () => project,
    updateHostingDeployment: async (_id, _organizationId, data) => {
      updates.push(data);
    },
  };
}

const env = { CLOUDFLARE_API_TOKEN: "test-token", AFU_HOSTING_CNAME_DOMAIN: "afuchat.com" };

test("a finished build is not published while its site address is still being assigned", async () => {
  const updates = [];
  // Cloudflare answers the unassigned address with 522, as it does before the
  // hostname is attached.
  const stub = stubFetch({ [DEPLOYMENT_URL]: 200, [PLATFORM_URL]: 522 });
  try {
    await finalizeRunnerDeployment(env, fakeDb(updates), "dep-123", "org-456", { retryDelaysMs: [] });
  } finally {
    stub.restore();
  }
  assert.equal(updates.length, 0, "the deployment must stay in flight, with no ready preview");
});

test("a site address that answers after the first check still publishes the deployment", async () => {
  const updates = [];
  let platformChecks = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url) === PLATFORM_URL) {
      platformChecks += 1;
      // The hostname answers only on the second look, as a freshly attached one does.
      return new Response(null, { status: platformChecks === 1 ? 522 : 200 });
    }
    if (String(url) === DEPLOYMENT_URL) return new Response(null, { status: 200 });
    return new Response(JSON.stringify({ success: true, result: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    await finalizeRunnerDeployment(env, fakeDb(updates), "dep-123", "org-456", { retryDelaysMs: [0] });
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(platformChecks, 2, "the address is checked again before the deployment settles");
  assert.equal(updates.length, 1);
  assert.equal(updates[0].status, "ready");
  assert.equal(updates[0].deployment_url, PLATFORM_URL);
});

test("the deployment is published once the site address answers", async () => {
  const updates = [];
  const stub = stubFetch({ [DEPLOYMENT_URL]: 200, [PLATFORM_URL]: 200 });
  try {
    await finalizeRunnerDeployment(env, fakeDb(updates), "dep-123", "org-456");
  } finally {
    stub.restore();
  }
  assert.equal(updates.length, 1);
  assert.equal(updates[0].status, "ready");
  assert.equal(updates[0].deployment_url, PLATFORM_URL);
  assert.equal(updates[0].error_message, null);
});
