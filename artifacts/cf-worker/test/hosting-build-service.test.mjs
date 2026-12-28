import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";

import {
  directUploadPublishPlan,
  processHostingDeploymentById,
  siteNeedsBuild,
} from "../src/lib/hosting-jobs.ts";

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** Swaps global fetch for a recording stub and restores it afterwards. */
function stubFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function fakeDb(deployment, project) {
  const updates = [];
  const logs = [];
  return {
    updates,
    logs,
    claimHostingDeploymentById: async () => deployment,
    getHostingProject: async () => project,
    getGithubInstallation: async () => ({ installation_id: "4242" }),
    updateHostingDeploymentByLease: async (_id, _lease, data) => { updates.push(data); },
    insertHostingDeploymentLogs: async rows => { logs.push(...rows); },
  };
}

function previewDeployment() {
  return {
    id: "dep-preview",
    project_id: "project-1",
    organization_id: "org-1",
    environment: "preview",
    branch: "feature-branch",
    commit_sha: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6a7b8c9d0",
    status: "queued",
    attempts: 1,
    max_attempts: 3,
    available_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

function builtStaticProject() {
  return {
    id: "project-1",
    organization_id: "org-1",
    provider: "cloudflare_pages",
    runtime: "static",
    provider_account_id: "42e79186125e8ff83e51f15816e074de",
    provider_project_name: "afu-site-ab12cd34",
    repository_full_name: "octocat/site",
    production_branch: "main",
    github_installation_id: "installation-1",
    install_command: "npm install",
    build_command: "npm run build",
    output_directory: "dist",
  };
}

test("a site with a build step is never published from its source files", () => {
  assert.equal(directUploadPublishPlan({ runnerConfigured: true, needsBuild: true }), "runner");
  assert.equal(directUploadPublishPlan({ runnerConfigured: true, needsBuild: false }), "runner");
  assert.equal(directUploadPublishPlan({ runnerConfigured: false, needsBuild: true }), "unavailable");
  assert.equal(directUploadPublishPlan({ runnerConfigured: false, needsBuild: false }), "files");
});

test("siteNeedsBuild follows the configured install or build command", () => {
  assert.equal(siteNeedsBuild({ install_command: "pnpm install", build_command: "pnpm build" }), true);
  assert.equal(siteNeedsBuild({ install_command: null, build_command: "next build" }), true);
  assert.equal(siteNeedsBuild({ install_command: "   ", build_command: null }), false);
});

function staticFilesProject() {
  return { ...builtStaticProject(), install_command: null, build_command: null, output_directory: null };
}

test("a repository too large to publish is reported as the site's own problem", async () => {
  const deployment = previewDeployment();
  const db = fakeDb(deployment, staticFilesProject());
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const stub = stubFetch(async (url) => {
    if (url.includes("/pages/projects/")) {
      return jsonResponse({ success: true, errors: [], messages: [], result: { name: "afu-site-ab12cd34", source: null } });
    }
    if (url.includes("/access_tokens")) {
      return jsonResponse({ token: "github-token", expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    }
    if (url.includes("/git/trees/")) return jsonResponse({ truncated: true, tree: [] });
    throw new Error(`unexpected request: ${url}`);
  });
  const env = {
    CLOUDFLARE_API_TOKEN: "cloudflare-platform-token",
    GITHUB_APP_ID: "6301456",
    GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
  };

  try {
    await processHostingDeploymentById(env, db, deployment.id);
  } finally {
    stub.restore();
  }

  assert.equal(db.updates.length, 1);
  const update = db.updates[0];
  assert.equal(update.status, "failed");
  assert.equal(update.error_code, "site_source_not_publishable");
  assert.match(update.error_message, /too many files to publish as a static site/);
  assert.doesNotMatch(update.error_message, /Hosting rejected/);
  assert.equal(
    stub.calls.some(call => call.url.includes("/deployments")),
    false,
    "no provider deployment is created for a repository that cannot be published",
  );
});

test("a preview deployment without a build service is retried instead of failing", async () => {
  const deployment = previewDeployment();
  const db = fakeDb(deployment, builtStaticProject());
  const stub = stubFetch(async (url) => {
    if (url.includes("/pages/projects/")) {
      return jsonResponse({ success: true, errors: [], messages: [], result: { name: "afu-site-ab12cd34", source: null } });
    }
    throw new Error(`unexpected request: ${url}`);
  });
  const env = { CLOUDFLARE_API_TOKEN: "cloudflare-platform-token" };

  try {
    await processHostingDeploymentById(env, db, deployment.id);
  } finally {
    stub.restore();
  }

  assert.equal(db.updates.length, 1);
  const update = db.updates[0];
  assert.equal(update.status, "queued", "the deployment waits for a worker that can build it");
  assert.equal(update.error_code, "hosting_build_unavailable");
  assert.match(update.error_message, /build service is not available/);
  assert.equal(update.completed_at, null);
  assert.ok(Date.parse(update.available_at) > Date.now(), "the retry is scheduled in the future");
  assert.equal(db.logs.length, 0, "no deployment log claims hosting rejected it");
  assert.equal(
    stub.calls.some(call => call.url.includes("/deployments")),
    false,
    "no provider deployment is created for a site that needs a build",
  );
});
