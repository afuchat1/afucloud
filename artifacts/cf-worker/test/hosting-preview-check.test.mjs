import assert from "node:assert/strict";
import test from "node:test";
import {
  PREVIEW_VERIFY_WINDOW_MS,
  deploymentPreviewServes,
  deploymentReadyAt,
  isProductionDeployment,
  previewUnavailableMessage,
  urlServesPage,
  verifyPreview,
} from "../src/lib/hosting-preview-check.ts";

const PLATFORM_URL = "https://preview-demo-site.afuchat.com";
const DEPLOYMENT_URL = "https://abc123.afu-demo-site.pages.dev";

/** Serves the given status per URL, or throws when the value is "throw". */
function stubFetch(responses) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const value = responses[String(url)];
    if (value === "throw") throw new Error("network unreachable");
    return new Response(null, { status: value ?? 500 });
  };
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

test("a URL serves only when it answers with a page", async () => {
  const stub = stubFetch({ "https://ok.test": 200, "https://empty.test": 404, "https://edge.test": 522, "https://down.test": "throw" });
  try {
    assert.equal(await urlServesPage("https://ok.test"), true);
    assert.equal(await urlServesPage("https://empty.test"), false);
    assert.equal(await urlServesPage("https://edge.test"), false);
    assert.equal(await urlServesPage("https://down.test"), null);
  } finally {
    stub.restore();
  }
});

test("a deployment that published nothing is not serving", async () => {
  const stub = stubFetch({ [DEPLOYMENT_URL]: 404, [PLATFORM_URL]: 200 });
  try {
    const serves = await deploymentPreviewServes({
      deploymentUrl: DEPLOYMENT_URL,
      platformUrl: PLATFORM_URL,
      isProduction: true,
    });
    assert.equal(serves, false);
    assert.deepEqual(stub.calls, [DEPLOYMENT_URL]);
  } finally {
    stub.restore();
  }
});

test("a production deployment also needs its platform hostname to answer", async () => {
  const stub = stubFetch({ [DEPLOYMENT_URL]: 200, [PLATFORM_URL]: 404 });
  try {
    assert.equal(
      await deploymentPreviewServes({ deploymentUrl: DEPLOYMENT_URL, platformUrl: PLATFORM_URL, isProduction: true }),
      false,
    );
  } finally {
    stub.restore();
  }

  const ok = stubFetch({ [DEPLOYMENT_URL]: 200, [PLATFORM_URL]: 200 });
  try {
    assert.equal(
      await deploymentPreviewServes({ deploymentUrl: DEPLOYMENT_URL, platformUrl: PLATFORM_URL, isProduction: true }),
      true,
    );
  } finally {
    ok.restore();
  }
});

test("a platform hostname the Worker cannot reach does not fail the deployment", async () => {
  const stub = stubFetch({ [DEPLOYMENT_URL]: 200, [PLATFORM_URL]: "throw" });
  try {
    assert.equal(
      await deploymentPreviewServes({ deploymentUrl: DEPLOYMENT_URL, platformUrl: PLATFORM_URL, isProduction: true }),
      true,
    );
  } finally {
    stub.restore();
  }
});

test("a preview-branch deployment is judged on its own URL only", async () => {
  const stub = stubFetch({ [DEPLOYMENT_URL]: 200, [PLATFORM_URL]: 404 });
  try {
    assert.equal(
      await deploymentPreviewServes({ deploymentUrl: DEPLOYMENT_URL, platformUrl: PLATFORM_URL, isProduction: false }),
      true,
    );
    assert.deepEqual(stub.calls, [DEPLOYMENT_URL]);
  } finally {
    stub.restore();
  }
});

test("a deployment without a URL is never serving", async () => {
  assert.equal(
    await deploymentPreviewServes({ deploymentUrl: null, platformUrl: PLATFORM_URL, isProduction: false }),
    false,
  );
});

test("production deployments are recognised by environment or branch", () => {
  assert.equal(isProductionDeployment({ environment: "production" }, "main"), true);
  assert.equal(
    isProductionDeployment({ environment: "preview", deployment_trigger: { metadata: { branch: "main" } } }, "main"),
    true,
  );
  assert.equal(
    isProductionDeployment({ environment: "preview", deployment_trigger: { metadata: { branch: "feature" } } }, "main"),
    false,
  );
  assert.equal(isProductionDeployment({ environment: "preview" }, null), false);
});

test("the verification wait is measured from when the provider finished deploying", () => {
  const endedOn = "2026-12-22T00:20:04.000Z";
  assert.equal(deploymentReadyAt({ latest_stage: { ended_on: endedOn } }, {}), Date.parse(endedOn));
  assert.equal(
    deploymentReadyAt({}, { started_at: "2026-12-22T00:19:09.000Z" }),
    Date.parse("2026-12-22T00:19:09.000Z"),
  );
  assert.ok(PREVIEW_VERIFY_WINDOW_MS > 0);
});

test("a build that does not answer yet waits, then is reported unavailable", async () => {
  const now = Date.parse("2026-12-22T00:20:00.000Z");
  const stub = stubFetch({ [DEPLOYMENT_URL]: 404, [PLATFORM_URL]: 200 });
  try {
    assert.equal(
      await verifyPreview({
        deploymentUrl: DEPLOYMENT_URL,
        platformUrl: PLATFORM_URL,
        isProduction: true,
        readyAt: now - 30_000,
        now,
      }),
      "waiting",
    );
    assert.equal(
      await verifyPreview({
        deploymentUrl: DEPLOYMENT_URL,
        platformUrl: PLATFORM_URL,
        isProduction: true,
        readyAt: now - 30 * 60_000,
        now,
      }),
      "unavailable",
    );
  } finally {
    stub.restore();
  }
});

test("a build whose site answers is serving", async () => {
  const now = Date.parse("2026-12-22T00:20:00.000Z");
  const stub = stubFetch({ [DEPLOYMENT_URL]: 200, [PLATFORM_URL]: 200 });
  try {
    assert.equal(
      await verifyPreview({
        deploymentUrl: DEPLOYMENT_URL,
        platformUrl: PLATFORM_URL,
        isProduction: true,
        readyAt: now,
        now,
      }),
      "serving",
    );
  } finally {
    stub.restore();
  }
});

test("the unavailable message names the URL the customer loads", () => {
  assert.match(previewUnavailableMessage(PLATFORM_URL), /preview-demo-site\.afuchat\.com/);
  assert.match(previewUnavailableMessage(PLATFORM_URL), /index\.html/);
});
