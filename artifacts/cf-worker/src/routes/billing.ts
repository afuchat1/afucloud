import { Hono } from "hono";
import type { AuthVariables, Env } from "../types";
import { createDbClient } from "../lib/db";
import {
  BILLING_TIERS,
  BillingError,
  createSubscriptionCheckout,
  getOrganizationEntitlements,
  isTierKey,
  publicSubscription,
} from "../lib/billing";
import { createHostingCheckout, getHostingSummary } from "../lib/hosting-billing";
import { isPaidHostingPlanKey } from "@workspace/hosting-core";
import { hasOrganizationPermission, requireAccountAuth, requireAuth } from "../middleware/auth";

const billing = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
billing.use("*", requireAuth, requireAccountAuth);

async function billingSummary(env: Env, organizationId: string) {
  const db = createDbClient(env);
  // The plan belongs to the organization that pays for it, and its usage is
  // everything inside that organization.
  const entitlements = await getOrganizationEntitlements(db, env, organizationId);
  const [projects, containers, apiKeys, storageBytes] = await Promise.all([
    db.getProjects(organizationId),
    db.getStorageContainers(organizationId),
    db.getApiKeyCountForOrganization(organizationId),
    db.getAccountStorageUsed(organizationId),
  ]);

  return {
    currentTier: entitlements.tierKey,
    subscription: publicSubscription(entitlements.subscription),
    checkoutConfigured: Boolean(
      env.WHOP_API_KEY &&
      env.WHOP_COMPANY_ID &&
      env.WHOP_PRODUCT_ID &&
      env.WHOP_PRO_PLAN_ID &&
      env.WHOP_BUSINESS_PLAN_ID,
    ),
    usage: {
      projects: projects.length,
      storageContainers: containers.length,
      apiKeys,
      storageBytes,
    },
    limits: entitlements.tier.limits,
    plans: Object.values(BILLING_TIERS),
    ecosystem: entitlements.ecosystem,
  };
}

async function handleSummary(c: any) {
  try {
    return c.json(await billingSummary(c.env, c.get("organizationId")!));
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    return c.json({
      error: error instanceof Error ? error.message : "Could not verify the AfuCloud subscription.",
    }, status as 400);
  }
}

billing.get("/", handleSummary);
billing.post("/sync", handleSummary);

// ── AfuCloud Hosting, included with the cloud plans ─────────────────────────
async function handleHostingSummary(c: any) {
  try {
    const db = createDbClient(c.env);
    return c.json(await getHostingSummary(db, c.env, c.get("userId")));
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    return c.json({
      error: error instanceof Error ? error.message : "Could not verify the AfuCloud Hosting plan.",
    }, status as 400);
  }
}

billing.get("/hosting", handleHostingSummary);
billing.post("/hosting/sync", handleHostingSummary);

billing.post("/hosting/checkout", async (c) => {
  const body = await c.req.json().catch(() => ({})) as { planKey?: unknown };
  if (!isPaidHostingPlanKey(body.planKey)) return c.json({ error: "Choose a valid hosting plan." }, 400);

  try {
    const db = createDbClient(c.env);
    const checkout = await createHostingCheckout(db, c.env, c.get("userId"), body.planKey);
    return c.json(checkout, 201);
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    return c.json({
      error: error instanceof Error ? error.message : "Could not start the hosting checkout.",
    }, status as 400);
  }
});

billing.post("/checkout", async (c) => {
  const body = await c.req.json().catch(() => ({})) as { planKey?: unknown };
  if (!isTierKey(body.planKey)) return c.json({ error: "Choose a valid paid plan." }, 400);
  // The plan belongs to the organization, so the checkout spends its money:
  // only a member the organization granted billing may start one.
  if (!hasOrganizationPermission(c, "organization.billing")) {
    return c.json({ error: "Your organization has not granted you billing access." }, 403);
  }

  try {
    const db = createDbClient(c.env);
    const checkout = await createSubscriptionCheckout(
      db,
      c.env,
      c.get("organizationId")!,
      c.get("userId"),
      body.planKey,
    );
    return c.json(checkout, 201);
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    return c.json({
      error: error instanceof Error ? error.message : "Could not start Whop checkout.",
    }, status as 400);
  }
});

export default billing;