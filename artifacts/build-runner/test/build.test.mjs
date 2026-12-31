import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildSite,
  deployWorker,
  ensurePackageManager,
  ensureWorkerOutput,
  findNextApp,
  findOpenNextWorker,
  findWorkerConfig,
  openNextConfig,
  parseWorkerUrl,
  resolveOutputPath,
  resolveWorkerDeployConfig,
} from "../src/build.mjs";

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

test("a bun site gets bun installed when the runner image does not carry it", async () => {
  const calls = [];
  const manager = await ensurePackageManager("bun install", {
    hasCommand: () => false,
    run: async (command, cwd) => {
      calls.push({ command, cwd });
      return "";
    },
  });
  assert.equal(manager, "bun");
  assert.equal(calls.length, 1);
  assert.match(calls[0].command, /npm install --global --prefix/);
  assert.match(calls[0].command, /bun@/);
});

test("a command whose package manager is already available installs nothing", async () => {
  const calls = [];
  const record = async () => {
    calls.push("ran");
    return "";
  };
  assert.equal(await ensurePackageManager("bun run build", { hasCommand: () => true, run: record }), null);
  assert.equal(await ensurePackageManager("npm install", { hasCommand: () => false, run: record }), null);
  assert.equal(calls.length, 0);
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

test("a project's own variables reach its build and stay out of the transcript", async () => {
  const calls = [];
  const result = await buildSite(
    job({ installCommand: "npm install", envVars: { API_URL: "https://api.example.test" } }),
    {
      clone: (_incomingJob, destDir) => writeFixture(destDir),
      run: async (command, cwd, env) => {
        calls.push({ command, cwd, env });
        if (command === "npm run build") {
          await mkdir(path.join(cwd, "dist"), { recursive: true });
          await writeFile(path.join(cwd, "dist", "index.html"), "<!doctype html><h1>hello</h1>");
          return "";
        }
        return command.startsWith("npm install") ? `installing with ${env?.API_URL ?? "unset"}` : "";
      },
      upload: async () => ({ deploymentUrl: "https://abc123.acme-site.pages.dev" }),
    },
  );
  const install = calls.find(call => call.command === "npm install");
  assert.equal(install.env.API_URL, "https://api.example.test");
  assert.equal(result.log.includes("https://api.example.test"), false);
  assert.match(result.log, /installing with \*\*\*/);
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

test("parseWorkerUrl reads the address Wrangler printed for the Worker", () => {
  const output = [
    "Uploaded ngabo-site (1.2 sec)",
    "Deployed ngabo-site triggers (2.4 sec)",
    "  https://ngabo-site.afuchat.workers.dev",
  ].join("\n");
  assert.equal(parseWorkerUrl(output), "https://ngabo-site.afuchat.workers.dev");
  assert.equal(parseWorkerUrl("no address here"), null);
});

test("deployWorker explains a repository with no Workers build configuration", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "worker-config-"));
  try {
    assert.equal(await findWorkerConfig(rootDir), null);
    await assert.rejects(
      deployWorker({ rootDir, job: job({ runtime: "worker" }) }),
      (error) => {
        assert.match(error.message, /produced no Cloudflare Worker bundle/);
        assert.match(error.message, /@opennextjs\/cloudflare/);
        return true;
      },
    );
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("a Worker config the build's plugin wrote is deployed instead of refused", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "worker-plugin-config-"));
  try {
    // The framework plugin writes its deploy config, so a plain `wrangler
    // deploy` finds the Worker even when the repository ships no config.
    await mkdir(path.join(rootDir, ".wrangler", "deploy"), { recursive: true });
    await writeFile(
      path.join(rootDir, ".wrangler", "deploy", "config.json"),
      JSON.stringify({ configPath: "../../dist/server/wrangler.json" }),
    );
    assert.deepEqual(await resolveWorkerDeployConfig(rootDir), { configPath: null, appDir: rootDir, found: true });
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("a Worker config only the build wrote is passed to Wrangler explicitly", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "worker-built-config-"));
  try {
    await mkdir(path.join(rootDir, "dist", "server"), { recursive: true });
    await writeFile(
      path.join(rootDir, "dist", "server", "wrangler.json"),
      JSON.stringify({ name: "acme-site", main: "index.js" }),
    );
    const resolved = await resolveWorkerDeployConfig(rootDir);
    assert.equal(resolved.found, true);
    assert.equal(resolved.configPath, path.join(rootDir, "dist", "server", "wrangler.json"));
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("a build with no Worker config at all is not deployable", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "worker-no-config-"));
  try {
    assert.deepEqual(await resolveWorkerDeployConfig(rootDir), { configPath: null, appDir: null, found: false });
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("a monorepo app's Worker config is found in its workspace folder", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "worker-monorepo-"));
  try {
    const appDir = path.join(rootDir, "artifacts", "my-app");
    await mkdir(appDir, { recursive: true });
    await writeFile(path.join(appDir, "wrangler.toml"), 'name = "my-app"\nmain = ".open-next/worker.js"\n');
    // The repository root holds no config of its own.
    assert.equal(await findWorkerConfig(rootDir), null);
    const resolved = await resolveWorkerDeployConfig(rootDir);
    assert.equal(resolved.found, true);
    assert.equal(resolved.appDir, appDir);
    assert.equal(resolved.configPath, null);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("an OpenNext build output without a config is deployed with one AfuCloud writes", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "worker-opennext-"));
  try {
    const appDir = path.join(rootDir, "artifacts", "site");
    await mkdir(path.join(appDir, ".open-next", "assets"), { recursive: true });
    await writeFile(path.join(appDir, ".open-next", "worker.js"), "export default {};\n");
    const found = await findOpenNextWorker(rootDir);
    assert.equal(found?.appDir, appDir);
    assert.deepEqual(await resolveWorkerDeployConfig(rootDir), { configPath: null, appDir: null, found: false });
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("a Next.js app with no Worker output is built through OpenNext", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "worker-next-app-"));
  try {
    const appDir = path.join(rootDir, "artifacts", "site");
    await mkdir(appDir, { recursive: true });
    await writeFile(
      path.join(appDir, "package.json"),
      JSON.stringify({ name: "site", dependencies: { next: "^15.0.0" } }),
    );
    assert.equal(await findNextApp(rootDir), appDir);

    const calls = [];
    const built = await ensureWorkerOutput({
      rootDir,
      job: job({ runtime: "worker" }),
      run: async (command, cwd) => {
        calls.push({ command, cwd });
        await mkdir(path.join(cwd, ".open-next"), { recursive: true });
        await writeFile(path.join(cwd, ".open-next", "worker.js"), "export default {};\n");
        return "";
      },
    });

    assert.equal(built, appDir);
    assert.equal(calls.length, 1);
    assert.match(calls[0].command, /opennextjs\/cloudflare/);
    assert.match(calls[0].command, / build --skipWranglerConfigCheck$/);
    assert.equal(calls[0].cwd, appDir);
    // OpenNext refuses to build without a config, so the runner writes one for a
    // repository that has never set it up.
    const config = await readFile(path.join(appDir, "open-next.config.ts"), "utf8");
    assert.equal(config, openNextConfig());
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("an OpenNext app is built with the script its repository declares", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "worker-next-script-"));
  try {
    const appDir = path.join(rootDir, "site");
    await mkdir(appDir, { recursive: true });
    await writeFile(
      path.join(appDir, "package.json"),
      JSON.stringify({
        name: "site",
        scripts: { build: "next build", "build:cloudflare": "NEXT_SERVER_BUILD=1 opennextjs-cloudflare build" },
        dependencies: { next: "^15.0.0" },
      }),
    );
    await writeFile(path.join(appDir, "open-next.config.ts"), "export default { default: {} };\n");
    // The app ships a Wrangler config for the bundle, which is not built yet.
    await writeFile(path.join(appDir, "wrangler.toml"), 'name = "site"\nmain = ".open-next/worker.js"\n');

    const calls = [];
    const built = await ensureWorkerOutput({
      rootDir,
      job: job({ runtime: "worker", installCommand: "pnpm install" }),
      run: async (command, cwd) => {
        calls.push({ command, cwd });
        await mkdir(path.join(cwd, ".open-next"), { recursive: true });
        await writeFile(path.join(cwd, ".open-next", "worker.js"), "export default {};\n");
        return "";
      },
    });

    assert.equal(built, appDir);
    assert.deepEqual(calls, [{ command: "pnpm run build:cloudflare", cwd: appDir }]);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("a Next.js app keeps the OpenNext config it ships", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "worker-next-config-"));
  try {
    const appDir = path.join(rootDir, "site");
    await mkdir(appDir, { recursive: true });
    await writeFile(
      path.join(appDir, "package.json"),
      JSON.stringify({ name: "site", dependencies: { next: "^15.0.0" } }),
    );
    const ownConfig = "export default { default: { override: {} } };\n";
    await writeFile(path.join(appDir, "open-next.config.ts"), ownConfig);

    await ensureWorkerOutput({
      rootDir,
      job: job({ runtime: "worker" }),
      run: async () => "",
    });

    assert.equal(await readFile(path.join(appDir, "open-next.config.ts"), "utf8"), ownConfig);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("a build that already produced a Worker is not built again", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "worker-already-built-"));
  try {
    await writeFile(path.join(rootDir, "wrangler.toml"), 'name = "site"\n');
    let ran = false;
    const built = await ensureWorkerOutput({
      rootDir,
      job: job({ runtime: "worker" }),
      run: async () => {
        ran = true;
        return "";
      },
    });
    assert.equal(built, null);
    assert.equal(ran, false);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("buildSite deploys a Worker site instead of uploading static files", async () => {
  let deployedRoot;

  const result = await buildSite(job({ runtime: "worker", outputDirectory: null }), {
    clone: (_incomingJob, destDir) => writeFixture(destDir, passingBuild),
    deploy: async ({ rootDir }) => {
      deployedRoot = rootDir;
      return { deploymentUrl: "https://ngabo-site.afuchat.workers.dev" };
    },
    upload: async () => {
      throw new Error("a Worker site must not be uploaded to Pages");
    },
  });

  assert.equal(result.deploymentUrl, "https://ngabo-site.afuchat.workers.dev");
  assert.ok(deployedRoot, "the Worker is deployed from the cloned repository");
  assert.match(result.log, /Deploying the Worker acme-site/);
  assert.match(result.log, /Deployed to https:\/\/ngabo-site\.afuchat\.workers\.dev/);
  // The temp workspace is gone once the deployment finishes.
  assert.equal(existsSync(deployedRoot), false);
});
