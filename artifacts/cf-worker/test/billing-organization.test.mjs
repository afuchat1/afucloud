import assert from "node:assert/strict";
import test from "node:test";

import { getOrganizationEntitlements } from "../src/lib/billing.ts";

function dbWith({ subscription, creatorId = "org-creator" }) {
  const asked = [];
  return {
    asked,
    getBillingSubscription: async (organizationId) => {
      asked.push(organizationId);
      return subscription;
    },
    getOrganizationBillingUserId: async (organizationId) => {
      asked.push(`creator:${organizationId}`);
      return creatorId;
    },
    getAfuchatPlans: async () => [],
    getAfuchatSubscriptions: async (userId) => {
      asked.push(`ecosystem:${userId}`);
      return [];
    },
  };
}

test("the organization's plan is read by organization id", async () => {
  const db = dbWith({
    subscription: {
      organization_id: "org-1",
      user_id: "payer",
      tier_key: "pro",
      status: "active",
      current_period_end: "2999-01-01T00:00:00Z",
    },
  });

  const entitlements = await getOrganizationEntitlements(db, {}, "org-1");

  assert.equal(entitlements.tierKey, "pro");
  assert.ok(db.asked.includes("org-1"), "the subscription is looked up by organization");
  assert.ok(!db.asked.includes("payer"), "the paying account is never used as the subscription key");
  assert.ok(db.asked.includes("ecosystem:payer"), "the AfuChat plan is read from the account that pays");
});

test("an organization with no subscription falls back to its creator's plan", async () => {
  const db = dbWith({ subscription: null, creatorId: "org-creator" });

  const entitlements = await getOrganizationEntitlements(db, {}, "org-2");

  assert.equal(entitlements.tierKey, "free");
  assert.ok(db.asked.includes("creator:org-2"), "the creator is asked only when the organization has no plan");
  assert.ok(db.asked.includes("ecosystem:org-creator"));
});
