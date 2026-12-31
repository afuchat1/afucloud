import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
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
 * Shown when a build produced no Worker bundle at all. It names what the
 * repository can do about it rather than one framework's setup, because a
 * server-rendered site can reach a Worker through more than one toolchain.
 */
export const WORKER_CONFIG_MISSING_MESSAGE =
  "This build produced no Cloudflare Worker bundle, so there was nothing to deploy. A server-rendered site has to build for Workers: add a wrangler config to the app, or for a Next.js app install @opennextjs/cloudflare, then deploy again.";

export async function findWorkerConfig(rootDir) {
  for (const file of WRANGLER_CONFIG_FILES) {
    const candidate = path.join(rootDir, file);
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile()) return candidate;
  }
  return null;
}

/**
 * A monorepo keeps its app in a workspace folder, so the Worker config and the
 * build output live there rather than at the repository root. These are the
 * folders a Worker build can be in: the root first, then the packages under it.
 */
const WORKSPACE_SCAN_DEPTH = 2;
const MAX_CANDIDATE_DIRECTORIES = 80;
const SKIP_WORKSPACE_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "public",
]);

async function childDirectories(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter(entry => entry.isDirectory() && !entry.name.startsWith(".") && !SKIP_WORKSPACE_DIRECTORIES.has(entry.name))
    .map(entry => path.join(dir, entry.name));
}

/** Every folder a Worker build could have written its output into, root first. */
export async function candidateDirectories(rootDir) {
  const root = path.resolve(rootDir);
  const found = [root];
  let frontier = [root];
  for (let depth = 0; depth < WORKSPACE_SCAN_DEPTH; depth += 1) {
    const next = [];
    for (const dir of frontier) next.push(...(await childDirectories(dir)));
    for (const dir of next) {
      if (found.length >= MAX_CANDIDATE_DIRECTORIES) return found;
      found.push(dir);
    }
    frontier = next;
  }
  return found;
}

/** The Worker bundle an OpenNext build writes for a Next.js app. */
const OPEN_NEXT_OUTPUT = path.join(".open-next", "worker.js");
/** The config AfuCloud writes when only the OpenNext build output is present. */
const OPEN_NEXT_WRANGLER_CONFIG = "wrangler.afucloud.jsonc";

/** The OpenNext build output under the workspace, or null when there is none. */
export async function findOpenNextWorker(rootDir) {
  for (const dir of await candidateDirectories(rootDir)) {
    const workerPath = path.join(dir, OPEN_NEXT_OUTPUT);
    if (await isFile(workerPath)) {
      return { appDir: dir, workerPath, assetsDir: path.join(dir, ".open-next", "assets") };
    }
  }
  return null;
}

/** The Next.js app under the workspace, so its OpenNext build can be run. */
export async function findNextApp(rootDir) {
  for (const dir of await candidateDirectories(rootDir)) {
    const manifest = await readFile(path.join(dir, "package.json"), "utf8").catch(() => null);
    if (!manifest) continue;
    try {
      const parsed = JSON.parse(manifest);
      const dependencies = { ...parsed?.dependencies, ...parsed?.devDependencies };
      if (dependencies?.next) return dir;
    } catch {
      // A manifest that does not parse is not a Next.js app.
    }
  }
  return null;
}

/**
 * The Wrangler config for an OpenNext build output. OpenNext writes the Worker
 * bundle and its static assets into `.open-next`, and Wrangler needs both named
 * explicitly, so the deploy can run without the repository shipping a config.
 */
export function openNextWranglerConfig(projectName) {
  return `${JSON.stringify({
    name: projectName,
    main: ".open-next/worker.js",
    compatibility_date: "2025-03-01",
    compatibility_flags: ["nodejs_compat"],
    assets: { directory: ".open-next/assets", binding: "ASSETS" },
  }, null, 2)}\n`;
}

/** The config file an OpenNext Cloudflare build refuses to run without. */
const OPEN_NEXT_CONFIG_FILE = "open-next.config.ts";

/**
 * The OpenNext Cloudflare config a Next.js site builds with. OpenNext aborts
 * without one, and it is written as a plain object rather than through
 * `defineCloudflareConfig` so a repository that has never installed the package
 * still builds: this is the same configuration that helper returns.
 */
export function openNextConfig() {
  return `// Written by AfuCloud so a Next.js site can build a Cloudflare Worker.
// A repository that ships its own open-next.config.ts keeps that one.
export default {
  default: {
    override: {
      wrapper: "cloudflare-node",
      converter: "edge",
      proxyExternalRequest: "fetch",
      incrementalCache: "dummy",
      tagCache: "dummy",
      queue: "dummy",
      cdnInvalidation: "dummy",
    },
    routePreloadingBehavior: "none",
  },
  edgeExternals: ["node:crypto"],
  cloudflare: { useWorkerdCondition: true },
  dangerous: { enableCacheInterception: false },
  middleware: {
    external: true,
    override: {
      wrapper: "cloudflare-edge",
      converter: "edge",
      proxyExternalRequest: "fetch",
      incrementalCache: "dummy",
      tagCache: "dummy",
      queue: "dummy",
    },
  },
};
`;
}

/** The scripts a repository uses to build its OpenNext bundle, most specific first. */
const OPEN_NEXT_BUILD_SCRIPTS = ["build:cloudflare", "build:worker"];

/** The package manager a project installs with, so its own scripts run with it. */
export function projectPackageManager(job) {
  const manager = String(job?.installCommand ?? "").trim().split(/\s+/)[0] ?? "";
  return ["pnpm", "yarn", "bun", "npm"].includes(manager) ? manager : "npm";
}

/**
 * The command that builds a Next.js app's Worker bundle. A repository that
 * declares its own OpenNext script keeps whatever it needs — a server build
 * flag, for instance — so that script is preferred over calling the CLI.
 */
export async function openNextBuildCommand(appDir, job) {
  const manifest = await readFile(path.join(appDir, "package.json"), "utf8").catch(() => null);
  let scripts = {};
  try {
    scripts = JSON.parse(manifest ?? "{}")?.scripts ?? {};
  } catch {
    // A manifest that does not parse declares no script.
  }
  const script = OPEN_NEXT_BUILD_SCRIPTS.find(name => typeof scripts[name] === "string");
  if (script) return `${projectPackageManager(job)} run ${script}`;
  const local = path.join(appDir, "node_modules", ".bin", "opennextjs-cloudflare");
  // The deploy step writes the Wrangler config for the bundle this build makes,
  // so the build does not need the repository to ship one.
  const build = "build --skipWranglerConfigCheck";
  return existsSync(local)
    ? `${shellQuote(local)} ${build}`
    : `npx --yes @opennextjs/cloudflare@1 ${build}`;
}

/**
 * A Next.js app only produces a Worker through an OpenNext build. When the
 * project's own build command left no Worker behind, the runner builds one, so
 * the site deploys instead of failing on a missing Worker config. Returns the
 * folder it built in, or null when the build already produced a Worker.
 */
export async function ensureWorkerOutput({ rootDir, job, run }) {
  if (await findOpenNextWorker(rootDir)) return null;
  const appDir = await findNextApp(rootDir);
  if (!appDir) return null;
  // An app set up for OpenNext ships open-next.config.ts; a repository that
  // builds its Worker another way keeps its own build.
  const openNextProject = await isFile(path.join(appDir, OPEN_NEXT_CONFIG_FILE));
  if (!openNextProject && (await resolveWorkerDeployConfig(rootDir)).found) return null;
  if (!openNextProject) await writeFile(path.join(appDir, OPEN_NEXT_CONFIG_FILE), openNextConfig(), "utf8");
  await run(await openNextBuildCommand(appDir, job), appDir);
  return appDir;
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
 * The config a Worker deploy runs with, and the folder it runs in. A folder with
 * its own config is deployed from there; otherwise the build's own plugin config
 * is used — Wrangler reads `.wrangler/deploy/config.json` by itself, and a bare
 * build-output config is passed to `--config`. `found: false` means the build
 * produced no Worker at all, which is the only case worth failing for.
 */
export async function resolveWorkerDeployConfig(rootDir) {
  for (const dir of await candidateDirectories(rootDir)) {
    if (await findWorkerConfig(dir)) return { configPath: null, appDir: dir, found: true };
    if (await isFile(path.join(dir, WRANGLER_DEPLOY_CONFIG))) {
      return { configPath: null, appDir: dir, found: true };
    }
    const generated = await findGeneratedWorkerConfig(dir);
    if (generated) return { configPath: generated, appDir: dir, found: true };
  }
  return { configPath: null, appDir: null, found: false };
}

/**
 * Deploys the Worker a server-rendered site built. Wrangler runs in the folder
 * that holds the Worker, and only the site's name is forced, keeping the address
 * stable across deployments. A build that left an OpenNext bundle but no config
 * is deployed with the config AfuCloud writes for it.
 */
export async function deployWorker({ rootDir, job }) {
  let target = await resolveWorkerDeployConfig(rootDir);
  if (!target.found) {
    const openNext = await findOpenNextWorker(rootDir);
    if (openNext) {
      const configPath = path.join(openNext.appDir, OPEN_NEXT_WRANGLER_CONFIG);
      await writeFile(configPath, openNextWranglerConfig(job.projectName), "utf8");
      target = { configPath, appDir: openNext.appDir, found: true };
    }
  }
  if (!target.found) throw new Error(WORKER_CONFIG_MISSING_MESSAGE);

  const appDir = target.appDir ?? rootDir;
  const configFlag = target.configPath ? ` --config=${shellQuote(target.configPath)}` : "";

  const localWrangler = path.join(appDir, "node_modules", ".bin", "wrangler");
  const wrangler = existsSync(localWrangler) ? shellQuote(localWrangler) : "npx --yes wrangler@4";
  const command = `${wrangler} deploy${configFlag} --name=${shellQuote(job.projectName)}`;

  const output = await spawnCommand(command, {
    cwd: appDir,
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
  const ensureWorker = deps.ensureWorker ?? ensureWorkerOutput;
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
      // A Next.js app builds a Worker through OpenNext, which the project's own
      // build command may not have run. Build it here so the site still deploys.
      const workerBuildDir = await ensureWorker({
        rootDir,
        job,
        run: (command, cwd) => runCommand(command, cwd, projectEnv),
      });
      if (workerBuildDir) append(`Built the Worker bundle in ${path.relative(rootDir, workerBuildDir) || "."}`);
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
