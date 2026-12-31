import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Deploys a built site as a Docker container on the AfuCloud VPS and routes it
 * through Caddy. This is the runner's "vps" provider: instead of uploading the
 * build to a managed host, the site keeps running on hardware AfuCloud owns.
 */

const DEFAULT_SITE_DOMAIN = "135.181.26.88.sslip.io";
const readinessTimeoutMs = 90_000;
const readinessIntervalMs = 1_500;

export function sitesDir(env = process.env) {
  return env.SITES_DIR || "/srv/afucloud/sites";
}

export function caddySitesDir(env = process.env) {
  return env.CADDY_SITES_DIR || "/srv/afucloud/caddy/sites";
}

export function caddyContainer(env = process.env) {
  return env.CADDY_CONTAINER || "afucloud-caddy";
}

export function siteDomain(env = process.env) {
  return (env.VPS_SITE_DOMAIN || DEFAULT_SITE_DOMAIN).trim().replace(/^\.+/, "");
}

/** `afu-amkaweesi` -> `amkaweesi`, matching the platform's site labels. */
export function siteSlug(projectName) {
  const name = String(projectName ?? "").trim().toLowerCase().replace(/^afu-/, "");
  const slug = name.replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!slug) throw new Error("The site name cannot be turned into a container name.");
  return slug;
}

export function containerHostname(job, env = process.env) {
  const domain = (job.siteDomain || siteDomain(env)).trim().replace(/^\.+/, "");
  return `preview-${siteSlug(job.projectName)}.${domain}`;
}

/** The port the application listens on inside its container. */
export function containerPort(job) {
  return job.runtime === "node" || job.runtime === "python" ? 3000 : 80;
}

function hashPort(slug) {
  let hash = 0;
  for (const character of slug) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return 10_000 + (hash % 40_000);
}

/** Published ports already used by other containers on the host. */
function usedPorts() {
  let output = "";
  try {
    output = execFileSync("docker", ["ps", "--format", "{{.Ports}}"], { encoding: "utf8" });
  } catch {
    return new Set();
  }
  const ports = new Set();
  for (const match of output.matchAll(/:(\d+)->/g)) ports.add(Number(match[1]));
  return ports;
}

export function allocatePort(slug, taken = usedPorts()) {
  let port = hashPort(slug);
  let attempts = 0;
  while (taken.has(port) && attempts < 1_000) {
    port += 1;
    attempts += 1;
  }
  return port;
}

/** Reads the start command a Node site declares, if it declares one. */
export async function nodeStartCommand(rootDir, job) {
  if (typeof job.runCommand === "string" && job.runCommand.trim()) return job.runCommand.trim();
  try {
    const manifest = JSON.parse(await readFile(path.join(rootDir, "package.json"), "utf8"));
    const start = manifest?.scripts?.start;
    if (typeof start === "string" && start.trim()) return start.trim();
  } catch {
    // A repository without a readable manifest falls through to the default.
  }
  return "node server.js";
}

/** Reads the start command a Python site declares, if it declares one. */
export async function pythonStartCommand(rootDir, job) {
  if (typeof job.runCommand === "string" && job.runCommand.trim()) return job.runCommand.trim();
  try {
    const procfile = await readFile(path.join(rootDir, "Procfile"), "utf8");
    const line = procfile
      .split("\n")
      .map(entry => entry.trim())
      .find(entry => entry.toLowerCase().startsWith("web:"));
    const command = line?.slice("web:".length).trim();
    if (command) return command;
  } catch {
    // A repository without a Procfile falls through to the default.
  }
  return "python main.py";
}

/**
 * A Dockerfile for a site that does not ship one. Static sites are served by
 * nginx from the build output; Node sites keep the dependencies the build
 * already installed and start the application's own start command.
 */
export async function generateDockerfile({ rootDir, job, outputDirectory }) {
  if (job.runtime === "node") {
    const start = await nodeStartCommand(rootDir, job);
    const port = containerPort(job);
    return [
      "FROM node:22-slim",
      "ENV NODE_ENV=production",
      "WORKDIR /app",
      "COPY . .",
      `ENV PORT=${port}`,
      `EXPOSE ${port}`,
      `CMD ["sh", "-c", ${JSON.stringify(start)}]`,
      "",
    ].join("\n");
  }

  if (job.runtime === "python") {
    const start = await pythonStartCommand(rootDir, job);
    const port = containerPort(job);
    const requirements = existsSync(path.join(rootDir, "requirements.txt"));
    return [
      "FROM python:3.12-slim",
      "ENV PYTHONUNBUFFERED=1",
      "WORKDIR /app",
      "COPY . .",
      ...(requirements ? ["RUN pip install --no-cache-dir -r requirements.txt"] : []),
      `ENV PORT=${port}`,
      `EXPOSE ${port}`,
      `CMD ["sh", "-c", ${JSON.stringify(start)}]`,
      "",
    ].join("\n");
  }

  const contextPath = path.resolve(rootDir, outputDirectory || ".");
  if (!contextPath.startsWith(path.resolve(rootDir))) {
    throw new Error("Invalid output directory");
  }
  const copyFrom = path.relative(path.resolve(rootDir), contextPath) || ".";
  return [
    "FROM nginx:1.27-alpine",
    `COPY ${copyFrom}/ /usr/share/nginx/html/`,
    "RUN printf 'server {\\n  listen 80;\\n  root /usr/share/nginx/html;\\n  index index.html;\\n  location / { try_files $uri $uri/ /index.html; }\\n}\\n' > /etc/nginx/conf.d/default.conf",
    "",
  ].join("\n");
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

/**
 * The port a repository's own Dockerfile publishes, from its last EXPOSE line.
 * The image's own metadata also carries the ports its base image declares, so
 * the file is the only place that says which port this application listens on.
 */
export async function dockerfileExposedPort(dockerfilePath) {
  try {
    const text = await readFile(dockerfilePath, "utf8");
    let port = null;
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const match = /^EXPOSE\s+(.+)$/i.exec(line);
      if (!match) continue;
      for (const entry of match[1].trim().split(/\s+/)) {
        const value = Number(entry.split("/")[0]);
        if (Number.isInteger(value) && value > 0) port = value;
      }
    }
    return port;
  } catch {
    return null;
  }
}

/** The port a repository's own image listens on, read from its EXPOSE lines. */
export async function imageExposedPort(image, run) {
  try {
    const output = String(
      await run(`docker image inspect --format '{{json .Config.ExposedPorts}}' ${image}`),
    ).trim();
    const exposed = JSON.parse(output || "null") ?? {};
    for (const entry of Object.keys(exposed)) {
      const port = Number(entry.split("/")[0]);
      if (Number.isInteger(port) && port > 0) return port;
    }
  } catch {
    // An image without EXPOSE keeps the runtime's default port.
  }
  return null;
}

/**
 * The project's environment variables for the running container. Values are
 * written to a 0600 file beside the site's Caddy route so they never show up in
 * a process list or the deployment log; a value spanning lines is passed with
 * `-e` instead, because Docker's env-file format cannot hold one.
 */
export async function writeSiteEnvironment({ job, slug, env = process.env }) {
  const sites = sitesDir(env);
  await mkdir(sites, { recursive: true });
  const filePath = path.join(sites, `${slug}.env`);
  const lines = [];
  const inline = [];
  for (const [name, value] of Object.entries(job.envVars ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    const text = String(value ?? "");
    if (text.includes("\n")) inline.push(`-e ${name}=${shellQuote(text)}`);
    else lines.push(`${name}=${text}`);
  }
  await writeFile(filePath, lines.length ? `${lines.join("\n")}\n` : "", { mode: 0o600 });
  return [...(lines.length ? [`--env-file ${shellQuote(filePath)}`] : []), ...inline];
}

/** The route a running site answers on: Caddy proxies its hostname to its container. */
export function caddyBlock(hostname, port) {
  return [
    `${hostname} {`,
    `\tencode gzip`,
    `\treverse_proxy 127.0.0.1:${port}`,
    `}`,
    "",
  ].join("\n");
}

async function waitForHealthy(port, url) {
  const deadline = Date.now() + readinessTimeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status < 500) return true;
    } catch {
      // The container is still starting; try again shortly.
    }
    await new Promise(resolve => setTimeout(resolve, readinessIntervalMs));
  }
  throw new Error(`The site did not start answering on ${url} within ${readinessTimeoutMs / 1000}s.`);
}

/**
 * Builds the image, starts the container and publishes it through Caddy.
 * `run` is injectable so the deploy can be tested without Docker.
 */
export async function deployContainer({ rootDir, job, run, env = process.env }) {
  const slug = siteSlug(job.projectName);
  const hostname = containerHostname(job, env);
  const image = `afucloud/site-${slug}:${String(job.commitSha || "latest").slice(0, 12)}`;
  const containerName = `afu-site-${slug}`;

  const declared = path.join(rootDir, "Dockerfile");
  const shipsDockerfile = existsSync(declared);
  let dockerfilePath = declared;
  if (!shipsDockerfile) {
    dockerfilePath = path.join(rootDir, "Dockerfile.afucloud");
    const outputDirectory = job.buildCommand ? job.outputDirectory || "." : ".";
    await writeFile(dockerfilePath, await generateDockerfile({ rootDir, job, outputDirectory }), "utf8");
  }

  await run(`docker build --pull -t ${image} -f ${dockerfilePath} ${rootDir}`);
  await run(`docker rm -f ${containerName} >/dev/null 2>&1 || true`);

  // A repository that ships its own Dockerfile decides the port it listens on:
  // its own EXPOSE line first, then the image metadata, then the runtime default.
  const port = (shipsDockerfile
    ? (await dockerfileExposedPort(declared)) ?? (await imageExposedPort(image, run))
    : null) ?? containerPort(job);
  const envArgs = await writeSiteEnvironment({ job, slug, env });

  const publishedPort = allocatePort(slug);
  await run(
    [
      "docker run -d",
      `--name ${containerName}`,
      "--restart unless-stopped",
      `-p 127.0.0.1:${publishedPort}:${port}`,
      `-e PORT=${port}`,
      "-e NODE_ENV=production",
      ...envArgs,
      "--label afucloud.site=" + slug,
      image,
    ].join(" "),
  );

  const url = `https://${hostname}`;
  await waitForHealthy(publishedPort, url);

  const sites = caddySitesDir(env);
  await mkdir(sites, { recursive: true });
  await writeFile(path.join(sites, `${slug}.caddy`), caddyBlock(hostname, publishedPort), "utf8");
  await run(`docker exec ${caddyContainer(env)} caddy reload --config /etc/caddy/Caddyfile`);

  return { deploymentUrl: url, image, containerName, publishedPort };
}
