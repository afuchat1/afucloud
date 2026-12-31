import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deployContainer } from "./container.mjs";

const commandTimeoutMs = 10 * 60 * 1000;
const maxLogChars = 4000;
const maxErrorChars = 2000;
const maxCapturedChars = 16000;

export function resolveOutputPath(workspaceDir, outputDirectory) {
  const workspace = path.resolve(workspaceDir);
  const target = path.resolve(workspace, outputDirectory || ".");
  if (target !== workspace && !target.startsWith(workspace + path.sep)) {
    throw new Error("Invalid output directory");
  }
  return target;
}

export function redactSecrets(text, job) {
  let result = String(text ?? "");
  // A project's own environment variables can hold credentials too, so their
  // values never reach the transcript.
  const projectSecrets = Object.values(job?.envVars ?? {});
  for (const secret of [job?.gitToken, job?.providerToken, job?.callbackToken, ...projectSecrets]) {
    if (typeof secret === "string" && secret.length > 0) {
      result = result.split(secret).join("***");
    }
  }
  return result;
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

/**
 * Package managers a site's commands can ask for that a plain runner image does
 * not carry. A repository with a bun lockfile installs with `bun install`, so
 * the runner fetches bun itself the first time a build needs it instead of
 * failing on an image that only ships Node.
 */
const PROVISIONED_MANAGERS = {
  bun: "bun@1.2.23",
};

function hasCommand(name) {
  try {
    execFileSync("sh", ["-c", `command -v ${name}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Installs the package manager a build command asks for when the runner does not
 * have it yet, and puts it on this process's PATH so the install and build
 * commands find it. Returns the manager it installed, or null.
 */
export async function ensurePackageManager(command, deps = {}) {
  const manager = String(command ?? "").trim().split(/\s+/)[0] ?? "";
  const packageSpec = PROVISIONED_MANAGERS[manager];
  if (!packageSpec) return null;
  const probe = deps.hasCommand ?? hasCommand;
  if (probe(manager)) return null;
  const runCommand = deps.run ?? run;
  const prefix = path.join(tmpdir(), "afu-tools");
  await runCommand(`npm install --global --prefix ${shellQuote(prefix)} ${packageSpec}`, tmpdir());
  process.env.PATH = `${path.join(prefix, "bin")}${path.delimiter}${process.env.PATH ?? ""}`;
  return manager;
}

function spawnCommand(command, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd, shell: true, env });
    let output = "";
    let settled = false;

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error(`Command timed out after 10 minutes: ${command}\n${output.slice(-maxErrorChars)}`));
    }, commandTimeoutMs);

    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(output);
    }

    const capture = (chunk) => {
      output = (output + chunk.toString()).slice(-maxCapturedChars);
    };

    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    child.on("error", (error) => finish(error));
    child.on("close", (code, signal) => {
      if (code === 0) {
        finish();
        return;
      }
      const reason = signal ? `signal ${signal}` : `exit code ${code}`;
      finish(new Error(`Command failed (${reason}): ${command}\n${output.slice(-maxErrorChars)}`));
    });
  });
}

export function run(command, cwd, extraEnv = {}) {
  return spawnCommand(command, { cwd, env: { ...process.env, ...extraEnv } });
}

export async function cloneRepository(job, destDir) {
  const remote = `https://x-access-token:${job.gitToken}@github.com/${job.repositoryFullName}.git`;
  await run("git init -q", destDir);
  await run(`git remote add origin ${shellQuote(remote)}`, destDir);
  await run(`git fetch --depth 1 origin ${shellQuote(job.commitSha)}`, destDir);
  await run("git checkout -q FETCH_HEAD", destDir);
}

function parseDeploymentUrl(output, projectName) {
  const project = projectName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const preview = output.match(new RegExp(`https://[a-z0-9]+\\.${project}\\.pages\\.dev`));
  if (preview) return preview[0];

  const complete = output.match(/Deployment complete! Take a peek over at\s+(\S+)/);
  if (complete) return complete[1];

  return `https://${projectName}.pages.dev`;
}

export async function uploadSite({ outputPath, job }) {
  const command = [
    "npx --yes wrangler@3 pages deploy",
    shellQuote(outputPath),
    `--project-name=${shellQuote(job.projectName)}`,
    `--branch=${shellQuote(job.branch)}`,
    `--commit-hash=${shellQuote(job.commitSha)}`,
    `--commit-message=${shellQuote(job.commitMessage || job.commitSha)}`,
    "--commit-dirty=true",
  ].join(" ");

  const output = await spawnCommand(command, {
    cwd: path.dirname(outputPath),
    env: {
      ...process.env,
      CLOUDFLARE_API_TOKEN: job.providerToken,
      CLOUDFLARE_ACCOUNT_ID: job.accountId,
    },
  });

  return { deploymentUrl: parseDeploymentUrl(output, job.projectName) };
}

/** Worker configuration files Wrangler reads from the project root. */
const WRANGLER_CONFIG_FILES = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];

/** The address Wrangler printed for the Worker it deployed. */
export function parseWorkerUrl(output) {
  const matches = String(output ?? "").match(/https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev/gi);
  return matches?.length ? matches[matches.length - 1] : null;
}

/**
 * Shown when a repository has no Workers build configuration. A server-rendered
 * TanStack Start app cannot be uploaded as static files, so it has to build for
 * Cloudflare Workers before AfuCloud can publish it.
 */
export const WORKER_CONFIG_MISSING_MESSAGE =
  "This repository does not build a Cloudflare Worker yet. Server-rendered TanStack Start sites deploy as a Worker: add @cloudflare/vite-plugin and a wrangler.jsonc with \"main\": \"@tanstack/react-start/server-entry\", then deploy again.";

export async function findWorkerConfig(rootDir) {
  for (const file of WRANGLER_CONFIG_FILES) {
    const candidate = path.join(rootDir, file);
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile()) return candidate;
  }
  return null;
}

/**
 * Wrangler's deploy config, which the framework's Cloudflare plugin writes into
 * the project so a plain `wrangler deploy` finds the Worker it just built. Its
 * presence means the repository does build a Worker even without a root config.
 */
const WRANGLER_DEPLOY_CONFIG = path.join(".wrangler", "deploy", "config.json");

/** Build outputs that hold the Worker config a plugin generated during a build. */
const GENERATED_WORKER_CONFIGS = [
  path.join("dist", "server", "wrangler.json"),
  path.join("dist", "wrangler.json"),
  path.join("build", "server", "wrangler.json"),
];

async function isFile(candidate) {
  const info = await stat(candidate).catch(() => null);
  return Boolean(info?.isFile());
}

/**
 * The Worker config a build wrote instead of shipping one in the repository, or
 * null when the build produced none.
 */
export async function findGeneratedWorkerConfig(rootDir) {
  for (const file of GENERATED_WORKER_CONFIGS) {
    const candidate = path.join(rootDir, file);
    if (await isFile(candidate)) return candidate;
  }
  return null;
}

/**
 * Deploys the Worker a server-rendered site built. The framework's Cloudflare
 * plugin writes the deployment config, so Wrangler is run in the project root
 * and only the site's name is forced, keeping the address stable across
 * deployments.
 */
/**
 * The config a Worker deploy runs with. A repository with a root config is
 * deployed with it; otherwise the build's own plugin config is used — Wrangler
 * reads `.wrangler/deploy/config.json` by itself, and a bare build-output config
 * is passed to `--config`. `found: false` means the build produced no Worker at
 * all, which is the only case worth failing for.
 */
export async function resolveWorkerDeployConfig(rootDir) {
  if (await findWorkerConfig(rootDir)) return { configPath: null, found: true };
  if (await isFile(path.join(rootDir, WRANGLER_DEPLOY_CONFIG))) {
    return { configPath: null, found: true };
  }
  const generated = await findGeneratedWorkerConfig(rootDir);
  return generated ? { configPath: generated, found: true } : { configPath: null, found: false };
}

export async function deployWorker({ rootDir, job }) {
  const { configPath, found } = await resolveWorkerDeployConfig(rootDir);
  if (!found) throw new Error(WORKER_CONFIG_MISSING_MESSAGE);
  const configFlag = configPath ? ` --config=${shellQuote(configPath)}` : "";

  const localWrangler = path.join(rootDir, "node_modules", ".bin", "wrangler");
  const wrangler = existsSync(localWrangler) ? shellQuote(localWrangler) : "npx --yes wrangler@4";
  const command = `${wrangler} deploy${configFlag} --name=${shellQuote(job.projectName)}`;

  const output = await spawnCommand(command, {
    cwd: rootDir,
    env: {
      ...process.env,
      CI: "true",
      CLOUDFLARE_API_TOKEN: job.providerToken,
      CLOUDFLARE_ACCOUNT_ID: job.accountId,
    },
  });

  const deploymentUrl = parseWorkerUrl(output);
  if (!deploymentUrl) {
    throw new Error("The Worker deployed but AfuCloud could not read its address. Try again.");
  }
  return { deploymentUrl };
}

async function assertOutputReady(outputPath) {
  const info = await stat(outputPath).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`Build output directory is missing: ${outputPath}`);
  const entries = await readdir(outputPath);
  if (entries.length === 0) throw new Error(`Build output directory is empty: ${outputPath}`);
}

export async function buildSite(job, deps = {}) {
  const clone = deps.clone ?? cloneRepository;
  const runCommand = deps.run ?? run;
  const upload = deps.upload ?? uploadSite;
  const deploy = deps.deploy ?? deployWorker;
  const onLog = deps.log ?? (() => {});
  const transcript = [];

  const tail = () => transcript.join("\n").slice(-maxLogChars);
  const append = (text) => {
    const clean = redactSecrets(text, job).trim();
    if (!clean) return;
    transcript.push(clean);
    onLog(clean);
  };

  const tempRoot = await mkdtemp(path.join(tmpdir(), "build-runner-"));
  const workspaceDir = path.join(tempRoot, "repo");

  try {
    append(`Cloning ${job.repositoryFullName} at ${job.commitSha}`);
    await mkdir(workspaceDir, { recursive: true });
    await clone(job, workspaceDir);

    const rootDir = path.resolve(workspaceDir, job.rootDirectory || ".");

    for (const command of [job.installCommand, job.buildCommand]) {
      const manager = await ensurePackageManager(command, { run: runCommand });
      if (manager) append(`Installed ${manager} for this build`);
    }

    // A project's own variables are visible to its install and build commands
    // too, so a front end that reads one at build time bakes in the right value.
    const projectEnv = job.envVars ?? {};

    if (job.installCommand) {
      append(`Installing dependencies: ${job.installCommand}`);
      append(await runCommand(job.installCommand, rootDir, projectEnv));
    }

    if (job.buildCommand) {
      append(`Building: ${job.buildCommand}`);
      append(await runCommand(job.buildCommand, rootDir, projectEnv));
    }

    // A VPS site runs on AfuCloud's own server: the build output becomes a
    // Docker image that stays running behind Caddy.
    if (job.provider === "vps") {
      append(`Starting the site on AfuCloud's server`);
      const containerDeploy = deps.deployContainer ?? deployContainer;
      const { deploymentUrl } = await containerDeploy({
        rootDir,
        job,
        run: command => runCommand(command, rootDir),
      });
      append(`Deployed to ${deploymentUrl}`);
      return { deploymentUrl, log: tail() };
    }

    // A Worker site renders on the server: its build output is a Worker bundle,
    // not a folder of static files, so it is deployed instead of uploaded.
    if (job.runtime === "worker") {
      append(`Deploying the Worker ${job.projectName}`);
      const { deploymentUrl } = await deploy({ rootDir, job });
      append(`Deployed to ${deploymentUrl}`);
      return { deploymentUrl, log: tail() };
    }

    // Without a build command the repository is expected to be served as-is.
    const outputDirectory = job.buildCommand ? job.outputDirectory : ".";
    const outputPath = resolveOutputPath(rootDir, outputDirectory);
    await assertOutputReady(outputPath);

    append(`Uploading ${outputPath}`);
    const { deploymentUrl } = await upload({ outputPath, job });
    append(`Deployed to ${deploymentUrl}`);

    return { deploymentUrl, log: tail() };
  } catch (error) {
    const failure = new Error(redactSecrets(error?.message ?? String(error), job));
    failure.log = tail();
    throw failure;
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
