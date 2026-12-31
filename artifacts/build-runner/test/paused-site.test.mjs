import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { parseSiteRoute, pauseSiteRoute, resumeSiteRoute } from "../src/paused-site.mjs";

const ROUTE = "preview-acme.example.com {\n\tencode gzip\n\treverse_proxy 127.0.0.1:12345\n}\n";

/** A server's on-disk layout: sites/, caddy/sites/ and caddy/paused/. */
async function fixture(route = ROUTE) {
  const root = await mkdtemp(path.join(tmpdir(), "afu-vps-"));
  const env = {
    SITES_DIR: path.join(root, "sites"),
    CADDY_SITES_DIR: path.join(root, "caddy", "sites"),
  };
  await mkdir(env.CADDY_SITES_DIR, { recursive: true });
  if (route) await writeFile(path.join(env.CADDY_SITES_DIR, "acme.caddy"), route, "utf8");
  return {
    root,
    env,
    routePath: path.join(env.CADDY_SITES_DIR, "acme.caddy"),
    pagePath: path.join(root, "caddy", "paused", "acme.html"),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

function recorder() {
  const commands = [];
  return { commands, run: async (command) => { commands.push(command); return ""; } };
}

test("a paused site answers with the paused page instead of its container", async () => {
  const { env, routePath, pagePath, cleanup } = await fixture();
  const { commands, run } = recorder();
  try {
    const result = await pauseSiteRoute({ projectName: "afu-acme", html: "<h1>paused</h1>", env, run });

    assert.equal(result.hostname, "preview-acme.example.com");
    const route = await readFile(routePath, "utf8");
    // Caddy serves the page from its own config mount, so no container is asked.
    assert.match(route, /^preview-acme\.example\.com \{$/m);
    assert.match(route, /respond "\{file\.\/etc\/caddy\/paused\/acme\.html\}" 503/);
    assert.doesNotMatch(route, /reverse_proxy/, "the site's own container is no longer proxied");
    // A temporarily unavailable site stays out of search results and out of caches.
    assert.match(route, /Retry-After "3600"/);
    assert.match(route, /X-Robots-Tag "noindex, nofollow"/);
    assert.match(route, /Cache-Control "no-store"/);
    assert.equal(await readFile(pagePath, "utf8"), "<h1>paused</h1>");
    assert.deepEqual(commands, ["docker exec afucloud-caddy caddy reload --config /etc/caddy/Caddyfile"]);
  } finally {
    await cleanup();
  }
});

test("pausing never rebuilds or restarts the site's container", async () => {
  const { env, cleanup } = await fixture();
  const { commands, run } = recorder();
  try {
    await pauseSiteRoute({ projectName: "afu-acme", html: "<h1>paused</h1>", env, run });
    // Only Caddy is reloaded: the running site is left exactly as it was.
    assert.equal(commands.length, 1);
    assert.doesNotMatch(commands[0], /docker (build|run|rm|restart|stop)/);
  } finally {
    await cleanup();
  }
});

test("resuming points Caddy back at the site's own container", async () => {
  const { env, routePath, pagePath, cleanup } = await fixture();
  const { commands, run } = recorder();
  try {
    await pauseSiteRoute({ projectName: "afu-acme", html: "<h1>paused</h1>", env, run });
    await resumeSiteRoute({ projectName: "afu-acme", env, run });

    const route = await readFile(routePath, "utf8");
    assert.equal(route, ROUTE, "the route the site had is put back exactly");
    await assert.rejects(readFile(pagePath, "utf8"), /ENOENT/);
    assert.equal(commands.length, 2);
    assert.match(commands[1], /caddy reload/);
  } finally {
    await cleanup();
  }
});

test("a pause that is retried still knows which route to put back", async () => {
  // A pause can fail after the route was swapped but before Caddy reloaded, so
  // the second attempt finds the paused route and has to read the record.
  const { env, routePath, cleanup } = await fixture();
  const { run } = recorder();
  try {
    await pauseSiteRoute({ projectName: "afu-acme", html: "<h1>paused</h1>", env, run });
    await pauseSiteRoute({ projectName: "afu-acme", html: "<h1>paused again</h1>", env, run });
    await resumeSiteRoute({ projectName: "afu-acme", env, run });

    assert.equal(await readFile(routePath, "utf8"), ROUTE);
  } finally {
    await cleanup();
  }
});

test("a site whose route was never written cannot be paused", async () => {
  const { env, cleanup } = await fixture(null);
  const { commands, run } = recorder();
  try {
    await assert.rejects(
      pauseSiteRoute({ projectName: "afu-acme", html: "<h1>paused</h1>", env, run }),
      /route could not be read/,
    );
    // Nothing was reloaded, so the site keeps serving as it was.
    assert.deepEqual(commands, []);
  } finally {
    await cleanup();
  }
});

test("a paused route is not mistaken for the site's own route", () => {
  assert.deepEqual(parseSiteRoute(ROUTE), { hostname: "preview-acme.example.com", port: 12345 });
  assert.equal(
    parseSiteRoute('preview-acme.example.com {\n\trespond "{file./etc/caddy/paused/acme.html}" 503\n}\n'),
    null,
  );
  assert.equal(parseSiteRoute(""), null);
});
