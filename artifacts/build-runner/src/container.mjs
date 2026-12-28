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
  return job.runtime === "node" ? 3000 : 80;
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

function caddyBlock(hostname, port) {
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
  const port = containerPort(job);
  const image = `afucloud/site-${slug}:${String(job.commitSha || "latest").slice(0, 12)}`;
  const containerName = `afu-site-${slug}`;

  const declared = path.join(rootDir, "Dockerfile");
  let dockerfilePath = declared;
  if (!existsSync(declared)) {
    dockerfilePath = path.join(rootDir, "Dockerfile.afucloud");
    const outputDirectory = job.buildCommand ? job.outputDirectory || "." : ".";
    await writeFile(dockerfilePath, await generateDockerfile({ rootDir, job, outputDirectory }), "utf8");
  }

  await run(`docker build --pull -t ${image} -f ${dockerfilePath} ${rootDir}`);
  await run(`docker rm -f ${containerName} >/dev/null 2>&1 || true`);

  const publishedPort = allocatePort(slug);
  await run(
    [
      "docker run -d",
      `--name ${containerName}`,
      "--restart unless-stopped",
      `-p 127.0.0.1:${publishedPort}:${port}`,
      `-e PORT=${port}`,
      "-e NODE_ENV=production",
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
