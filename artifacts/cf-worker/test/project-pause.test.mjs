import assert from "node:assert/strict";
import test from "node:test";

import { activeProjects, projectsToPause, resumeBlocker } from "@workspace/hosting-core";
import { getOrganizationEntitlements, planHasExpired, planLapsed } from "../src/lib/billing.ts";
import projectRoutes from "../src/routes/projects.ts";

const freeGate = { planName: "Free", limit: 2, expired: false, overUsage: false };

function project(id, createdAt, pausedAt = null) {
  return { id, created_at: createdAt, paused_at: pausedAt };
}

test("the dashboard can pause and resume a project", () => {
  const signatures = projectRoutes.routes.map(route => `${route.method} ${route.path}`);
  assert.ok(signatures.includes("POST /:id/pause"), "a person pauses one project by hand");
  assert.ok(signatures.includes("POST /:id/resume"), "resuming is a separate decision from pausing");
});

test("a free plan keeps its newest projects active and pauses the rest", () => {
  const projects = [
    project("oldest", "2026-01-01T00:00:00Z"),
    project("middle", "2026-02-01T00:00:00Z"),
    project("newest", "2026-03-01T00:00:00Z"),
  ];
  const pause = projectsToPause(projects, freeGate);
  assert.deepEqual(pause, [{ id: "oldest", reason: "plan_limit" }]);
});

test("losing the subscription pauses everything beyond the free allowance", () => {
  const projects = [
    project("one", "2026-01-01T00:00:00Z"),
    project("two", "2026-02-01T00:00:00Z"),
    project("three", "2026-03-01T00:00:00Z"),
    project("four", "2026-04-01T00:00:00Z"),
  ];
  const pause = projectsToPause(projects, { ...freeGate, expired: true });
  assert.deepEqual(pause, [
    { id: "one", reason: "plan_expired" },
    { id: "two", reason: "plan_expired" },
  ]);
});

test("going over the plan's usage pauses every active project", () => {
  const projects = [
    project("one", "2026-01-01T00:00:00Z"),
    project("two", "2026-02-01T00:00:00Z"),
    project("three", "2026-03-01T00:00:00Z", "2026-03-02T00:00:00Z"),
  ];
  const pause = projectsToPause(projects, { ...freeGate, overUsage: true });
  assert.deepEqual(pause.map(item => item.reason), ["usage_limit", "usage_limit"]);
  assert.deepEqual(activeProjects(projects).map(item => item.id), ["one", "two"]);
});

test("a project already paused is never paused twice", () => {
  const projects = [
    project("one", "2026-01-01T00:00:00Z", "2026-05-01T00:00:00Z"),
    project("two", "2026-02-01T00:00:00Z"),
    project("three", "2026-03-01T00:00:00Z"),
  ];
  assert.deepEqual(projectsToPause(projects, freeGate), []);
});

test("resuming needs a free slot, so one project has to pause first", () => {
  assert.match(resumeBlocker(freeGate, 2), /Pause another project first/);
  assert.equal(resumeBlocker(freeGate, 1), null);
  assert.match(resumeBlocker({ ...freeGate, overUsage: true }, 0), /over its storage limit/);
});

test("an unfinished checkout is not an expired plan", () => {
  assert.equal(planHasExpired(null), false);
  assert.equal(planHasExpired({ status: "pending_payment" }), false);
  assert.equal(planHasExpired({ status: "creating_checkout" }), false);
  assert.equal(planHasExpired({ status: "active", current_period_end: "2999-01-01T00:00:00Z" }), false);
});

test("a plan from another Afu product keeps the account's limits", async () => {
  const afuchatPlan = {
    id: "plan-platinum",
    name: "Platinum",
    description: "",
    acoin_price: 2500,
    duration_days: 365,
    features: [],
    tier: "platinum",
  };
  const db = {
    getBillingSubscription: async () => ({
      organization_id: "org-1",
      user_id: "user-with-afuchat-plan",
      tier_key: "pro",
      status: "canceled",
      current_period_end: "2026-12-03T09:08:12Z",
    }),
    getOrganizationBillingUserId: async () => "user-with-afuchat-plan",
    getAfuchatPlans: async () => [afuchatPlan],
    getAfuchatSubscriptions: async () => [
      { plan_id: afuchatPlan.id, started_at: "2026-12-25T08:00:00Z", expires_at: "2027-12-25T08:00:00Z" },
    ],
  };

  const entitlements = await getOrganizationEntitlements(db, {}, "org-1");

  assert.equal(entitlements.expired, false, "an active AfuChat plan covers AfuCloud");
  assert.equal(entitlements.tierKey, "platinum");
  assert.equal(entitlements.tier.limits.projects, 50);
});

test("without another Afu plan a lapsed AfuCloud subscription expires the account", async () => {
  const db = {
    getBillingSubscription: async () => ({ organization_id: "org-2", user_id: "user-without-plan", tier_key: "pro", status: "canceled" }),
    getOrganizationBillingUserId: async () => "user-without-plan",
    getAfuchatPlans: async () => [],
    getAfuchatSubscriptions: async () => [],
  };

  const entitlements = await getOrganizationEntitlements(db, {}, "org-2");

  assert.equal(entitlements.expired, true);
  assert.equal(entitlements.tierKey, "free");
});

test("planLapsed ignores an AfuCloud subscription covered by another Afu plan", () => {
  const lapsed = { status: "canceled" };
  assert.equal(planLapsed(lapsed, null), true);
  assert.equal(planLapsed(lapsed, { subscription: null }), true);
  assert.equal(planLapsed(lapsed, { subscription: { tier: "platinum" } }), false);
  assert.equal(planLapsed({ status: "active" }, { subscription: { tier: "silver" } }), false);
});

test("a lapsed subscription expires the plan", () => {
  assert.equal(planHasExpired({ status: "canceled" }), true);
  assert.equal(planHasExpired({ status: "expired" }), true);
  assert.equal(
    planHasExpired({ status: "active", current_period_end: "2020-01-01T00:00:00Z" }),
    true,
  );
});
