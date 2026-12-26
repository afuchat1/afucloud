import assert from "node:assert/strict";
import test from "node:test";

import { HOSTING_PLANS, projectsToPause, resumeBlocker } from "@workspace/hosting-core";
import hostingRoutes from "../src/routes/hosting.ts";

function routeSignatures() {
  return hostingRoutes.routes.map(route => `${route.method} ${route.path}`);
}

function site(id, createdAt, pausedAt = null) {
  return { id, created_at: createdAt, paused_at: pausedAt };
}

test("a hosted site can be paused and resumed from the hosting list", () => {
  const signatures = routeSignatures();
  assert.ok(signatures.includes("POST /projects/:projectId/pause"), "a person pauses a site by hand");
  assert.ok(signatures.includes("POST /projects/:projectId/resume"), "resuming is a separate decision");
});

test("hosted sites follow the Cloud Hosting plan allowances", () => {
  // Sites, custom domains and monthly builds, exactly as the Cloud Hosting docs
  // list them for Free, Starter, Business and Agency.
  assert.deepEqual(
    Object.values(HOSTING_PLANS).map(plan => [
      plan.key,
      plan.projects,
      plan.customDomains,
      plan.buildsPerMonth,
      plan.monthlyPriceUsd,
    ]),
    [
      ["free", 1, 1, 100, 0],
      ["starter", 3, 3, 300, 3],
      ["business", 10, 10, 1000, 8],
      ["agency", 30, 30, 3000, 20],
    ],
  );
});

test("a free account keeps only its newest site publishing", () => {
  const sites = [
    site("older", "2026-01-01T00:00:00Z"),
    site("newer", "2026-02-01T00:00:00Z"),
  ];
  const pause = projectsToPause(sites, {
    planName: "Free",
    limit: HOSTING_PLANS.free.projects,
    expired: true,
    overUsage: false,
  });
  assert.deepEqual(pause, [{ id: "older", reason: "plan_expired" }]);
});

test("a site already paused is never paused twice", () => {
  const sites = [
    site("paused", "2026-01-01T00:00:00Z", "2026-03-01T00:00:00Z"),
    site("active", "2026-02-01T00:00:00Z"),
  ];
  assert.deepEqual(projectsToPause(sites, {
    planName: "Starter",
    limit: HOSTING_PLANS.starter.projects,
    expired: false,
    overUsage: false,
  }), []);
});

test("resuming a site needs a free active slot", () => {
  const gate = { planName: "Starter", limit: 3, expired: false, overUsage: false };
  assert.match(resumeBlocker(gate, 3), /Pause another project first/);
  assert.equal(resumeBlocker(gate, 2), null);
});
