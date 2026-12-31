import assert from "node:assert/strict";
import test from "node:test";

import hostingRoutes from "../src/routes/hosting.ts";
import { MoveRejected, planProviderMove } from "../src/lib/hosting-move.ts";

function project(overrides = {}) {
  return {
    provider: "cloudflare_pages",
    runtime: "static",
    paused_at: null,
    ...overrides,
  };
}

test("an existing static site can be moved to AfuCloud's own server", () => {
  assert.equal(planProviderMove(project(), "vps"), "vps");
  assert.equal(planProviderMove(project({ runtime: "node" }), "vps"), "vps");
});

test("asking for the provider the site already runs on is not a move", () => {
  assert.equal(planProviderMove(project(), "cloudflare_pages"), null);
  assert.equal(planProviderMove(project({ provider: "vps" }), "vps"), null);
  assert.equal(planProviderMove(project(), undefined), null);
});

test("a move only ever targets AfuCloud's own server", () => {
  assert.throws(
    () => planProviderMove(project(), "cloudflare_workers"),
    error => error instanceof MoveRejected && error.status === 400,
  );
});

test("a paused site is resumed before it can be moved", () => {
  assert.throws(
    () => planProviderMove(project({ paused_at: "2026-12-31T06:47:37Z" }), "vps"),
    error => error instanceof MoveRejected && error.status === 409,
  );
});

test("a runtime the server cannot host is refused with the reason", () => {
  assert.throws(
    () => planProviderMove(project({ runtime: "worker" }), "vps"),
    error =>
      error instanceof MoveRejected &&
      error.status === 422 &&
      /static sites and Node\.js/.test(error.message),
  );
});

test("the dashboard moves a site through the project settings route", () => {
  const patch = hostingRoutes.routes.find(
    route => route.method === "PATCH" && route.path === "/projects/:projectId",
  );
  assert.ok(patch, "moving a site reuses the settings update, so nothing is recreated");
});
