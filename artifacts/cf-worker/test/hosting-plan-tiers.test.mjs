import assert from "node:assert/strict";
import test from "node:test";

import { hostingPlanKeyForTierRank } from "@workspace/hosting-core";
import { hostingEntitlement } from "../src/lib/hosting-billing.ts";

test("hosting follows the account's plan tier", () => {
  // Free, Standard, Pro and Platinum include the Free, Starter, Business and
  // Agency allowances, the same ladder the cloud plan quotas use.
  assert.deepEqual([0, 1, 2, 3].map(hostingPlanKeyForTierRank), ["free", "starter", "business", "agency"]);

  // A Platinum account with no hosting subscription is never held to Free.
  const entitlement = hostingEntitlement(null, 3);
  assert.equal(entitlement.planKey, "agency");
  assert.equal(entitlement.plan.projects, 30);
  assert.equal(entitlement.includedByPlan, true);
});

test("a paid hosting plan is never lowered by the account plan", () => {
  const paid = { status: "active", plan_key: "agency", current_period_end: "2030-01-01T00:00:00.000Z" };
  const entitlement = hostingEntitlement(paid, 1);
  assert.equal(entitlement.planKey, "agency");
  assert.equal(entitlement.includedByPlan, false);
});

test("a lapsed hosting subscription falls back to the plan's allowance", () => {
  const lapsed = { status: "active", plan_key: "business", current_period_end: "2020-01-01T00:00:00.000Z" };
  const entitlement = hostingEntitlement(lapsed, 1);
  assert.equal(entitlement.planKey, "starter");
  assert.equal(entitlement.includedByPlan, true);
});
