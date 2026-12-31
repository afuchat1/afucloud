import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { caddyBlock, caddyContainer, caddySitesDir, siteSlug, sitesDir } from "./container.mjs";

/**
 * Pausing a site on AfuCloud's own server, without touching the site itself.
 *
 * A VPS site's container keeps running when it is paused: what changes is the
 * Caddy route in front of it. The site's route is swapped for one that answers
 * every address with the same paused page a Cloudflare-hosted site answers with,
 * served by Caddy from disk. A pause and a resume are therefore a file write and
 * a config reload — never a rebuild, a redeploy or a restart of the container,
 * so nothing the site is running is lost.
 *
 * The live route is written beside the site's environment file before it is
 * replaced, so a resume puts back exactly the hostname and loopback port the
 * site had, even if the pause had to be retried halfway through.
 */

/** Where paused pages are written on the host, inside Caddy's config mount. */
export function pausedSitesDir(env = process.env) {
  return env.CADDY_PAUSED_DIR || path.join(path.dirname(caddySitesDir(env)), "paused");
}

/** That same directory as the Caddy container sees it. */
export function caddyPausedRoot(env = process.env) {
  return (env.CADDY_PAUSED_ROOT || "/etc/caddy/paused").replace(/\/+$/, "");
}

/** How long a paused visitor is told to wait before asking again, in seconds. */
const PAUSED_RETRY_AFTER = "3600";

/**
 * The hostname and loopback port a live route publishes, or null for anything
 * that is not one — including the paused route this module writes.
 */
export function parseSiteRoute(text) {
  const source = String(text ?? "");
  const hostname = source.split("\n")[0]?.trim().replace(/\s*\{$/, "").trim() ?? "";
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(hostname)) return null;
  const proxy = /reverse_proxy\s+127\.0\.0\.1:(\d+)/.exec(source);
  if (!proxy) return null;
  return { hostname, port: Number(proxy[1]) };
}

/** The route a paused site answers with: its paused page, and not the site. */
export function pausedRouteBlock(hostname, fileName, env = process.env) {
  return [
    `${hostname} {`,
    `\tencode gzip`,
    `\theader {`,
    `\t\tContent-Type "text/html; charset=utf-8"`,
    `\t\tCache-Control "no-store"`,
    `\t\tRetry-After "${PAUSED_RETRY_AFTER}"`,
    `\t\tX-Robots-Tag "noindex, nofollow"`,
    `\t}`,
    `\trespond "{file.${caddyPausedRoot(env)}/${fileName}}" 503`,
    `}`,
    "",
  ].join("\n");
}

function routeRecordPath(slug, env) {
  return path.join(sitesDir(env), `${slug}.route.json`);
}

async function readRouteRecord(filePath) {
  try {
    const record = JSON.parse(await readFile(filePath, "utf8"));
    const hostname = typeof record?.hostname === "string" ? record.hostname.trim() : "";
    const port = Number(record?.port);
    if (!hostname || !Number.isInteger(port) || port <= 0) return null;
    return { hostname, port };
  } catch {
    return null;
  }
}

async function reloadCaddy(env, run) {
  await run(`docker exec ${caddyContainer(env)} caddy reload --config /etc/caddy/Caddyfile`);
}

/**
 * Answers every address of the site with the paused page instead of the site.
 * The container is left running, so resuming needs no redeploy.
 */
export async function pauseSiteRoute({ projectName, html, env = process.env, run }) {
  const slug = siteSlug(projectName);
  const sites = caddySitesDir(env);
  const routePath = path.join(sites, `${slug}.caddy`);
  const recordPath = routeRecordPath(slug, env);
  const live = await readFile(routePath, "utf8").catch(() => "");
  // A retried pause finds the paused route already in place; the live one it
  // replaced is in the record, so the resume still knows what to put back.
  const route = parseSiteRoute(live) ?? (await readRouteRecord(recordPath));
  if (!route) {
    throw new Error("This site's route could not be read, so it cannot be paused yet.");
  }

  await mkdir(sitesDir(env), { recursive: true });
  await writeFile(recordPath, `${JSON.stringify(route, null, 2)}\n`, "utf8");
  const paused = pausedSitesDir(env);
  await mkdir(paused, { recursive: true });
  const fileName = `${slug}.html`;
  await writeFile(path.join(paused, fileName), String(html ?? ""), "utf8");
  await writeFile(routePath, pausedRouteBlock(route.hostname, fileName, env), "utf8");
  await reloadCaddy(env, run);
  return { hostname: route.hostname, file: fileName };
}

/** Puts the site's own route back, so Caddy reaches its container again. */
export async function resumeSiteRoute({ projectName, env = process.env, run }) {
  const slug = siteSlug(projectName);
  const sites = caddySitesDir(env);
  const routePath = path.join(sites, `${slug}.caddy`);
  const recordPath = routeRecordPath(slug, env);
  const live = await readFile(routePath, "utf8").catch(() => "");
  const route = parseSiteRoute(live) ?? (await readRouteRecord(recordPath));
  if (!route) {
    throw new Error("This site's route could not be read, so it cannot be put back yet.");
  }

  await writeFile(routePath, caddyBlock(route.hostname, route.port), "utf8");
  await reloadCaddy(env, run);
  // The page and the record have done their job; a later pause writes both again.
  await rm(path.join(pausedSitesDir(env), `${slug}.html`), { force: true }).catch(() => {});
  await rm(recordPath, { force: true }).catch(() => {});
  return { hostname: route.hostname };
}
