import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCallbackUrl,
  buildRunnerUrl,
  dispatchSiteBuild,
} from "../src/lib/build-dispatch.ts";

const RUNNER_TOKEN = "runner-shared-secret-token";
const GIT_TOKEN = "ghs_github-installation-token-value";
const PROVIDER_TOKEN = "cf-organization-access-token-value";

function baseEnv(extra = {}) {
  return {
    BUILD_RUNNER_URL: "https://runner.afuchat.internal",
    BUILD_RUNNER_TOKEN: RUNNER_TOKEN,
    API_BASE_URL: "https://api.afuchat.com",
    ...extra,
  };
}

// Same shape as BuildDispatchDeps in build-dispatch.ts: injectable token
// getters, so this test never touches GitHub or Cloudflare.
const deps = {
  getGitToken: async () => GIT_TOKEN,
  getProviderToken: async () => PROVIDER_TOKEN,
};

function dispatchInput() {
  return {
    deployment: {
      id: "dep-123",
      organization_id: "org-456",
      commit_sha: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6a7b8c9d0",
      branch: "main",
      commit_message: "Add hero section",
    },
    project: {
      organization_id: "org-456",
      provider_account_id: "cloudflare-account-id",
      provider_project_name: "afu-demo-site-ab12cd34",
      repository_full_name: "octocat/demo-repo",
      root_directory: ".",
      install_command: "npm install",
      build_command: "npm run build",
      output_directory: "dist",
    },
    installation: { installation_id: "424242" },
  };
}

/** Swaps global fetch for a recording stub and restores it afterwards. */
function stubFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

test("buildRunnerUrl trims the configured runner URL and rejects empty values", () => {
  assert.equal(buildRunnerUrl(baseEnv()), "https://runner.afuchat.internal");
  assert.equal(
    buildRunnerUrl(baseEnv({ BUILD_RUNNER_URL: "  https://runner.afuchat.internal  " })),
    "https://runner.afuchat.internal",
  );
  assert.equal(buildRunnerUrl({}), null);
  assert.equal(buildRunnerUrl({ BUILD_RUNNER_URL: "   " }), null);
});

test("buildCallbackUrl points at the hosting build callback and needs a base URL", () => {
  assert.equal(buildCallbackUrl(baseEnv()), "https://api.afuchat.com/v1/hosting/builds/callback");
  assert.equal(
    buildCallbackUrl(baseEnv({ API_BASE_URL: "https://api.afuchat.com/" })),
    "https://api.afuchat.com/v1/hosting/builds/callback",
  );
  assert.equal(buildCallbackUrl({}), null);
  assert.equal(buildCallbackUrl(baseEnv({ API_BASE_URL: "" })), null);
});

test("dispatchSiteBuild does nothing when the runner is not configured", async () => {
  const stub = stubFetch(async () => new Response("{}", { status: 200 }));
  try {
    for (const env of [
      baseEnv({ BUILD_RUNNER_URL: undefined }),
      baseEnv({ BUILD_RUNNER_TOKEN: undefined }),
      baseEnv({ API_BASE_URL: undefined }),
    ]) {
      const result = await dispatchSiteBuild(env, {}, dispatchInput(), deps);
      assert.deepEqual(result, { dispatched: false });
    }
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});

test("dispatchSiteBuild posts the build job with tokens in the body and header", async () => {
  const stub = stubFetch(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  try {
    const result = await dispatchSiteBuild(baseEnv(), {}, dispatchInput(), deps);
    assert.deepEqual(result, { dispatched: true });
    assert.equal(stub.calls.length, 1);
    const { url, init } = stub.calls[0];
    assert.equal(url, "https://runner.afuchat.internal/build");
    assert.equal(init.method, "POST");
    const headers = new Headers(init.headers);
    assert.equal(headers.get("authorization"), `Bearer ${RUNNER_TOKEN}`);
    assert.equal(headers.get("content-type"), "application/json");

    const body = JSON.parse(String(init.body));
    assert.equal(body.deploymentId, "dep-123");
    assert.equal(body.organizationId, "org-456");
    assert.equal(body.accountId, "cloudflare-account-id");
    assert.equal(body.projectName, "afu-demo-site-ab12cd34");
    assert.equal(body.repositoryFullName, "octocat/demo-repo");
    assert.equal(body.commitSha, "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6a7b8c9d0");
    assert.equal(body.branch, "main");
    assert.equal(body.commitMessage, "Add hero section");
    assert.equal(body.callbackUrl, "https://api.afuchat.com/v1/hosting/builds/callback");
    assert.equal(body.callbackToken, RUNNER_TOKEN);
    assert.equal(body.gitToken, GIT_TOKEN);
    assert.equal(body.providerToken, PROVIDER_TOKEN);

    // Every secret value must travel at most once in the JSON payload: the
    // runner token also rides the authorization header, and duplicating any
    // secret in the body would leak it into runner request logs.
    const serialized = String(init.body);
    for (const secret of [GIT_TOKEN, PROVIDER_TOKEN, RUNNER_TOKEN]) {
      const occurrences = serialized.split(secret).length - 1;
      assert.ok(occurrences <= 1, `secret appears ${occurrences} times in the body`);
    }
  } finally {
    stub.restore();
  }
});

test("a preview build of a Worker site deploys to its own Worker", async () => {
  const stub = stubFetch(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
  try {
    const input = dispatchInput();
    input.project.runtime = "worker";
    input.deployment.environment = "preview";
    await dispatchSiteBuild(baseEnv(), {}, input, deps);
    const preview = JSON.parse(String(stub.calls[0].init.body));
    assert.equal(preview.projectName, "afu-demo-site-ab12cd34-preview");

    input.deployment.environment = "production";
    await dispatchSiteBuild(baseEnv(), {}, input, deps);
    const production = JSON.parse(String(stub.calls[1].init.body));
    assert.equal(production.projectName, "afu-demo-site-ab12cd34");
  } finally {
    stub.restore();
  }
});

test("dispatchSiteBuild reports a rejected runner credential as retryable infrastructure", async () => {
  for (const status of [401, 403]) {
    const stub = stubFetch(async () => new Response("unauthorized", { status }));
    try {
      await assert.rejects(
        dispatchSiteBuild(baseEnv(), {}, dispatchInput(), deps),
        error =>
          error instanceof Error &&
          error.retryable === true &&
          /build service rejected the build request/.test(error.message) &&
          !/Reconnect hosting/.test(error.message),
        `runner answered ${status}`,
      );
    } finally {
      stub.restore();
    }
  }
});

test("dispatchSiteBuild surfaces the runner's HTTP status on any other rejection", async () => {
  const stub = stubFetch(async () => new Response("bad request", { status: 422 }));
  try {
    await assert.rejects(
      dispatchSiteBuild(baseEnv(), {}, dispatchInput(), deps),
      error => error instanceof Error && error.status === 422,
    );
  } finally {
    stub.restore();
  }
});

test("a site on AfuCloud's own server receives its environment variables", async () => {
  const stub = stubFetch(async () => new Response("{}", { status: 200 }));
  try {
    const env = baseEnv({
      VPS_RUNNER_URL: "https://vps.afuchat.internal",
      VPS_RUNNER_TOKEN: "vps-runner-token",
    });
    const input = dispatchInput();
    input.project.provider = "vps";
    input.project.id = "proj-789";
    const lookups = [];
    const result = await dispatchSiteBuild(env, {}, input, {
      ...deps,
      getEnvVars: async (projectId, organizationId, environment) => {
        lookups.push({ projectId, organizationId, environment });
        return { DATABASE_URL: "postgres://local/db" };
      },
    });
    assert.deepEqual(result, { dispatched: true });
    const body = JSON.parse(String(stub.calls[0].init.body));
    assert.deepEqual(body.envVars, { DATABASE_URL: "postgres://local/db" });
    assert.equal(body.provider, "vps");
    assert.deepEqual(lookups, [
      { projectId: "proj-789", organizationId: "org-456", environment: "production" },
    ]);
  } finally {
    stub.restore();
  }
});

test("a Cloudflare site keeps its environment variables out of the runner request", async () => {
  const stub = stubFetch(async () => new Response("{}", { status: 200 }));
  try {
    const input = dispatchInput();
    let asked = false;
    await dispatchSiteBuild(baseEnv(), {}, input, {
      ...deps,
      getEnvVars: async () => {
        asked = true;
        return { DATABASE_URL: "postgres://local/db" };
      },
    });
    const body = JSON.parse(String(stub.calls[0].init.body));
    assert.equal(body.envVars, undefined);
    assert.equal(asked, false);
  } finally {
    stub.restore();
  }
});

test("dispatchSiteBuild reports a plain error when the runner is unreachable", async () => {
  const stub = stubFetch(async () => {
    throw new Error("connection refused");
  });
  try {
    await assert.rejects(
      dispatchSiteBuild(baseEnv(), {}, dispatchInput(), deps),
      error => error instanceof Error && error.status === undefined,
    );
  } finally {
    stub.restore();
  }
});
