import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildSite, resolveOutputPath } from "../src/build.mjs";

const passingBuild = `
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("dist", { recursive: true });
writeFileSync("dist/index.html", "<!doctype html><h1>hello</h1>");
`;

const failingBuild = `
console.error("fixture build exploded");
process.exit(3);
`;

function job(overrides = {}) {
  return {
    deploymentId: "dep_1",
    organizationId: "org_1",
    accountId: "acct_1",
    projectName: "acme-site",
    repositoryFullName: "acme/site",
    commitSha: "0123456789abcdef",
    branch: "main",
    commitMessage: "deploy from test",
    installCommand: "",
    buildCommand: "npm run build",
    outputDirectory: "dist",
    rootDirectory: ".",
    gitToken: "ghs_test_token_value",
    providerToken: "cf_test_token_value",
    callbackUrl: "https://example.test/callback",
    callbackToken: "callback_token_value",
    ...overrides,
  };
}

async function writeFixture(destDir, buildScript = passingBuild) {
  await mkdir(destDir, { recursive: true });
  await writeFile(
    path.join(destDir, "package.json"),
    JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { build: "node build.mjs" } }),
  );
  await writeFile(path.join(destDir, "build.mjs"), buildScript);
}

test("resolveOutputPath keeps output inside the workspace", async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), "resolve-output-"));
  try {
    assert.equal(resolveOutputPath(workspace, "dist"), path.join(workspace, "dist"));
    assert.equal(resolveOutputPath(workspace, "."), workspace);
    assert.equal(resolveOutputPath(workspace, ""), workspace);
    assert.throws(() => resolveOutputPath(workspace, "../escape"), { message: "Invalid output directory" });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("buildSite clones, builds and uploads the resolved output", async () => {
  let uploadedPath;
  let uploadedJob;

  const result = await buildSite(job(), {
    clone: (incomingJob, destDir) => {
      assert.equal(incomingJob.repositoryFullName, "acme/site");
      return writeFixture(destDir);
    },
    upload: async ({ outputPath, job: incomingJob }) => {
      const entries = await readdir(outputPath);
      assert.ok(entries.includes("index.html"), `expected index.html in ${entries.join(", ")}`);
      uploadedPath = outputPath;
      uploadedJob = incomingJob;
      return { deploymentUrl: "https://abc123.acme-site.pages.dev" };
    },
  });

  assert.equal(result.deploymentUrl, "https://abc123.acme-site.pages.dev");
  assert.equal(uploadedJob.deploymentId, "dep_1");
  assert.ok(result.log.length > 0);
  assert.ok(result.log.length <= 4000);
  assert.match(result.log, /Deployed to https:\/\/abc123\.acme-site\.pages\.dev/);
  // The temp workspace is gone once the build finishes.
  assert.equal(existsSync(uploadedPath), false);
});

test("buildSite rejects with the build command error output", async () => {
  await assert.rejects(
    buildSite(job(), {
      clone: (_incomingJob, destDir) => writeFixture(destDir, failingBuild),
      upload: async () => {
        throw new Error("upload must not run when the build fails");
      },
    }),
    (error) => {
      assert.match(error.message, /fixture build exploded/);
      return true;
    },
  );
});

test("buildSite removes its temp workspace after a failure", async () => {
  let workspacePath;

  await assert.rejects(
    buildSite(job(), {
      clone: (_incomingJob, destDir) => {
        workspacePath = destDir;
        return writeFixture(destDir, failingBuild);
      },
      upload: async () => ({ deploymentUrl: "https://unused.test" }),
    }),
  );

  assert.ok(workspacePath, "clone should have received a workspace path");
  assert.equal(existsSync(workspacePath), false);
  assert.equal(existsSync(path.dirname(workspacePath)), false);
});
