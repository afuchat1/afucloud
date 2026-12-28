/**
 * AfuCloud Hosting billing.
 *
 * An active AfuCloud cloud plan includes hosting: Standard covers Starter, Pro
 * covers Business and Platinum covers Agency, and a bigger hosting plan can be
 * bought on its own through the separate Whop hosting product. The account's
 * allowance is the higher of the two, so a paying account is never held to the
 * Free site allowance. Every quota comes from `@workspace/hosting-core`'s
 * HOSTING_PLANS, which mirrors the Cloud Hosting docs, so what a customer is
 * sold is what the platform enforces.
 */
import type { Env } from "../types";
import type { createDbClient } from "./db";
import {
  HOSTING_PLANS,
  hostingPlanForKey,
  hostingPlanKeyForTierRank,
  hostingPlanRank,
  isPaidHostingPlanKey,
  type HostingPlan,
  type HostingPlanKey,
  type PaidHostingPlanKey,
} from "@workspace/hosting-core";
import {
  BillingError,
  findPaidPayment,
  getEcosystemSummary,
  hasPaidAccess,
  membershipAccountId,
  membershipProductId,
  paymentPlanId,
  planHasExpired,
  whopRequest,
} from "./billing";
import { tierRank } from "./ecosystem-plans";

type Db = ReturnType<typeof createDbClient>;

/**
 * Public Whop identifiers for the AfuCloud Hosting product — the same values
 * `wrangler.toml` carries. They are not secrets; the WHOP_HOSTING_* vars override
 * them, so another Whop store can be pointed at without a code change.
 */
const DEFAULT_HOSTING_PRODUCT_ID = "prod_X52zPSxCFYtYq";
const DEFAULT_HOSTING_PLAN_IDS: Record<PaidHostingPlanKey, string> = {
  starter: "plan_kxNi7tPy12K79",
  business: "plan_wyKFACfm7EGL9",
  agency: "plan_5MwpcuFEA06xb",
};

export function hostingProductId(env: Env): string {
  return env.WHOP_HOSTING_PRODUCT_ID ?? DEFAULT_HOSTING_PRODUCT_ID;
}

export function hostingPlanId(env: Env, planKey: PaidHostingPlanKey): string {
  if (planKey === "starter") return env.WHOP_HOSTING_STARTER_PLAN_ID ?? DEFAULT_HOSTING_PLAN_IDS.starter;
  if (planKey === "business") return env.WHOP_HOSTING_BUSINESS_PLAN_ID ?? DEFAULT_HOSTING_PLAN_IDS.business;
  return env.WHOP_HOSTING_AGENCY_PLAN_ID ?? DEFAULT_HOSTING_PLAN_IDS.agency;
}

export function hostingCheckoutConfigured(env: Env): boolean {
  return Boolean(env.WHOP_API_KEY && env.WHOP_COMPANY_ID);
}

export type HostingEntitlement = {
  planKey: HostingPlanKey;
  plan: HostingPlan;
  subscription: any | null;
  /** True when the allowance comes from the account's cloud plan, not a hosting subscription. */
  includedByPlan: boolean;
};

/**
 * The hosting plan an account is entitled to: the higher of its paid hosting
 * subscription (from the last verified state, so a lapsed or unfinished one
 * keeps no paid allowances) and the allowance its active cloud plan includes.
 */
export function hostingEntitlement(subscription: any | null, includedTierRank = 0): HostingEntitlement {
  const paid = Boolean(subscription) &&
    hasPaidAccess(subscription.status) &&
    !planHasExpired(subscription);
  const subscribedKey: HostingPlanKey =
    paid && isPaidHostingPlanKey(subscription.plan_key) ? subscription.plan_key : "free";
  const planKey = hostingPlanKeyForTierRank(Math.max(hostingPlanRank(subscribedKey), includedTierRank));
  return {
    planKey,
    plan: hostingPlanForKey(planKey),
    subscription,
    includedByPlan: hostingPlanRank(planKey) > hostingPlanRank(subscribedKey),
  };
}

/**
 * Rank of the AfuChat plan that covers this account, which is what its cloud
 * plan allowance (and so its included hosting) follows.
 */
export async function hostingTierRank(db: Db, userId: string): Promise<number> {
  const ecosystem = await getEcosystemSummary(db, userId).catch(() => null);
  return tierRank(ecosystem?.subscription?.tier);
}

export function publicHostingSubscription(subscription: any | null) {
  if (!subscription) return null;
  return {
    planKey: subscription.plan_key,
    status: subscription.status,
    currentPeriodEnd: subscription.current_period_end ?? null,
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    manageUrl: subscription.manage_url ?? null,
    checkoutPending: subscription.status === "pending_payment" || subscription.status === "creating_checkout",
  };
}

/** Every hosting plan, for the dashboard's plan grid. */
export function publicHostingPlans() {
  return Object.values(HOSTING_PLANS);
}

async function verifyHostingMembership(env: Env, membershipId: string, subscription: any): Promise<any> {
  if (!membershipId.startsWith("mem_")) {
    throw new BillingError("Whop returned an invalid membership reference.", 409);
  }
  const membership = await whopRequest(env, `/memberships/${encodeURIComponent(membershipId)}`, "GET");
  const accountId = membershipAccountId(membership);
  const productId = membershipProductId(membership);
  const planId = paymentPlanId(membership);

  if (accountId && accountId !== env.WHOP_COMPANY_ID) {
    throw new BillingError("The membership belongs to a different Whop account.", 409);
  }
  if (productId && productId !== env.WHOP_HOSTING_PRODUCT_ID) {
    throw new BillingError("The membership is not an AfuCloud Hosting plan.", 409);
  }
  if (planId && planId !== subscription.whop_plan_id) {
    throw new BillingError("The membership does not match the selected hosting plan.", 409);
  }
  const linkedUserId = membership?.metadata?.afucloud_user_id;
  if (typeof linkedUserId === "string" && linkedUserId !== subscription.user_id) {
    throw new BillingError("The Whop membership is linked to a different AfuCloud account.", 409);
  }
  if (
    membership?.checkout_configuration_id &&
    subscription.whop_checkout_configuration_id &&
    membership.checkout_configuration_id !== subscription.whop_checkout_configuration_id
  ) {
    throw new BillingError("The membership does not match this hosting checkout.", 409);
  }

  const status = String(membership?.status ?? "unresolved").toLowerCase();
  const allowedStatuses = new Set([
    "active", "trialing", "past_due", "canceling", "paused", "completed",
    "canceled", "expired", "unresolved",
  ]);
  return {
    status: allowedStatuses.has(status) ? status : "unresolved",
    current_period_end: membership?.current_period_end ?? membership?.renewal_period_end ?? null,
    cancel_at_period_end: Boolean(membership?.cancel_at_period_end),
    manage_url: typeof membership?.manage_url === "string" ? membership.manage_url : null,
  };
}

/** The hosting membership this account owns, matched on product, plan and account. */
async function findHostingMembership(
  env: Env,
  userId: string,
  subscription: any,
): Promise<{ id: string; planKey: PaidHostingPlanKey; planId: string; checkoutConfigurationId: string | null } | null> {
  const candidates = (["agency", "business", "starter"] as PaidHostingPlanKey[])
    .map(planKey => ({ planKey, planId: hostingPlanId(env, planKey) }))
    .filter((plan): plan is { planKey: PaidHostingPlanKey; planId: string } =>
      typeof plan.planId === "string" && plan.planId.length > 0,
    );

  for (const plan of candidates) {
    const query = new URLSearchParams({
      account_id: env.WHOP_COMPANY_ID!,
      first: "100",
      order: "created_at",
      direction: "desc",
    });
    query.append("product_ids[]", env.WHOP_HOSTING_PRODUCT_ID!);
    query.append("plan_ids[]", plan.planId);
    for (const status of ["active", "trialing", "past_due", "canceling"]) query.append("statuses[]", status);

    const payload = await whopRequest(
      env,
      `/memberships?${query.toString()}`,
      "GET",
      undefined,
      undefined,
      true,
    );
    const memberships = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : [];
    const membership = memberships.find((item: any) => {
      const metadataUserId = item.metadata?.afucloud_user_id;
      const checkoutMatches = typeof subscription?.whop_checkout_configuration_id === "string" &&
        item.checkout_configuration_id === subscription.whop_checkout_configuration_id;
      return (metadataUserId === userId || (metadataUserId == null && checkoutMatches)) &&
        typeof item.id === "string" &&
        item.id.startsWith("mem_") &&
        hasPaidAccess(item.status) &&
        paymentPlanId(item) === plan.planId &&
        membershipProductId(item) === env.WHOP_HOSTING_PRODUCT_ID &&
        membershipAccountId(item) === env.WHOP_COMPANY_ID;
    });

    if (membership) {
      const checkoutId = membership.checkout_configuration_id ?? membership.checkout_configuration?.id ?? null;
      return {
        id: membership.id,
        planKey: plan.planKey,
        planId: plan.planId,
        checkoutConfigurationId: typeof checkoutId === "string" ? checkoutId : null,
      };
    }
  }
  return null;
}

async function persistHostingMembership(
  db: Db,
  env: Env,
  userId: string,
  subscription: any,
  membershipId: string,
  paymentId?: string | null,
) {
  const verified = await verifyHostingMembership(env, membershipId, subscription);
  return db.upsertHostingSubscription({
    user_id: userId,
    plan_key: subscription.plan_key,
    status: verified.status,
    whop_product_id: env.WHOP_HOSTING_PRODUCT_ID,
    whop_plan_id: subscription.whop_plan_id,
    whop_checkout_configuration_id: subscription.whop_checkout_configuration_id,
    whop_membership_id: membershipId,
    whop_payment_id: paymentId === undefined ? subscription.whop_payment_id ?? null : paymentId,
    current_period_end: verified.current_period_end,
    cancel_at_period_end: verified.cancel_at_period_end,
    manage_url: verified.manage_url,
    updated_at: new Date().toISOString(),
  });
}

/**
 * Whop stays the access authority. A hosting subscription is only linked after
 * the account, product, plan and authenticated AfuCloud user all match.
 */
export async function resolveHostingSubscription(db: Db, env: Env, userId: string): Promise<any | null> {
  const subscription = await db.getHostingSubscription(userId);
  if (!hostingCheckoutConfigured(env)) return subscription;

  if (subscription?.whop_membership_id) {
    const verified = await verifyHostingMembership(env, subscription.whop_membership_id, subscription);
    return db.upsertHostingSubscription({
      ...subscription,
      status: verified.status,
      current_period_end: verified.current_period_end,
      cancel_at_period_end: verified.cancel_at_period_end,
      manage_url: verified.manage_url,
      updated_at: new Date().toISOString(),
    });
  }

  if (!subscription) return null;

  if (subscription.whop_plan_id && subscription.whop_checkout_configuration_id) {
    const payment = await findPaidPayment(env, subscription);
    const membershipId = payment?.membership_id ?? payment?.membership?.id;
    if (typeof membershipId === "string") {
      return persistHostingMembership(db, env, userId, subscription, membershipId, payment?.id ?? null);
    }
  }

  const membership = await findHostingMembership(env, userId, subscription);
  if (!membership) return subscription;

  return persistHostingMembership(
    db,
    env,
    userId,
    {
      ...subscription,
      plan_key: membership.planKey,
      whop_plan_id: membership.planId,
      whop_checkout_configuration_id: membership.checkoutConfigurationId,
    },
    membership.id,
    null,
  );
}

/** The hosting summary the dashboard renders: current plan, usage ceilings, and all plans. */
export async function getHostingSummary(db: Db, env: Env, userId: string) {
  const [subscription, includedTierRank] = await Promise.all([
    resolveHostingSubscription(db, env, userId).catch(() => null),
    hostingTierRank(db, userId),
  ]);
  const entitlement = hostingEntitlement(subscription, includedTierRank);
  const [sites, domains, buildsThisMonth] = await Promise.all([
    db.getHostingSitesForUser(userId).catch(() => [] as any[]),
    db.countHostingDomainsForUser(userId).catch(() => 0),
    db.countHostingDeploymentsForUserSince(userId, startOfMonth()).catch(() => 0),
  ]);
  return {
    planKey: entitlement.planKey,
    plan: entitlement.plan,
    includedByPlan: entitlement.includedByPlan,
    subscription: publicHostingSubscription(subscription),
    checkoutConfigured: hostingCheckoutConfigured(env),
    plans: publicHostingPlans(),
    usage: {
      projects: sites.length,
      customDomains: domains,
      buildsThisMonth,
    },
  };
}

/** First moment of the current calendar month, in UTC. */
export function startOfMonth(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

export async function createHostingCheckout(
  db: Db,
  env: Env,
  userId: string,
  planKey: PaidHostingPlanKey,
): Promise<{ purchaseUrl: string }> {
  if (!hostingCheckoutConfigured(env)) {
    throw new BillingError("AfuCloud Hosting checkout is not configured yet.", 503);
  }

  const existing = await resolveHostingSubscription(db, env, userId);
  if (hasPaidAccess(existing?.status)) {
    throw new BillingError("Manage or cancel your current hosting plan before starting another one.", 409);
  }

  if (existing?.status === "pending_payment" && existing.whop_checkout_configuration_id) {
    if (existing.plan_key !== planKey) {
      throw new BillingError("Finish or refresh your pending hosting checkout before choosing a different plan.", 409);
    }
    const checkout = await whopRequest(
      env,
      `/checkout_configurations/${encodeURIComponent(existing.whop_checkout_configuration_id)}`,
      "GET",
    );
    const checkoutPlanId = checkout?.plan?.id ?? checkout?.plan_id;
    if (
      checkout?.id === existing.whop_checkout_configuration_id &&
      checkoutPlanId === existing.whop_plan_id &&
      typeof checkout?.purchase_url === "string"
    ) {
      return { purchaseUrl: checkout.purchase_url };
    }
    throw new BillingError("Your existing hosting checkout is still pending. Refresh before retrying.", 409);
  }

  if (existing?.status === "creating_checkout") {
    const updatedAt = Date.parse(existing.updated_at ?? "");
    if (!Number.isFinite(updatedAt) || Date.now() - updatedAt < 2 * 60 * 1000) {
      throw new BillingError("Your hosting checkout is still being prepared. Wait a moment, then refresh.", 409);
    }
  }

  const planId = hostingPlanId(env, planKey)!;
  await db.upsertHostingSubscription({
    user_id: userId,
    plan_key: planKey,
    status: "creating_checkout",
    whop_product_id: env.WHOP_HOSTING_PRODUCT_ID,
    whop_plan_id: null,
    whop_checkout_configuration_id: null,
    whop_membership_id: null,
    whop_payment_id: null,
    current_period_end: null,
    cancel_at_period_end: false,
    manage_url: null,
    updated_at: new Date().toISOString(),
  });

  try {
    const redirect = new URL("https://cloud.afuchat.com/settings");
    redirect.searchParams.set("billing", "return");
    redirect.searchParams.set("product", "hosting");
    const checkout = await whopRequest(env, "/checkout_configurations", "POST", {
      plan_id: planId,
      redirect_url: redirect.toString(),
      metadata: {
        afucloud_user_id: userId,
        afucloud_hosting_plan: planKey,
      },
    });
    if (typeof checkout?.id !== "string" || typeof checkout?.purchase_url !== "string") {
      throw new BillingError("Whop did not return a hosted checkout link.", 502);
    }

    await db.upsertHostingSubscription({
      user_id: userId,
      plan_key: planKey,
      status: "pending_payment",
      whop_product_id: env.WHOP_HOSTING_PRODUCT_ID,
      whop_plan_id: planId,
      whop_checkout_configuration_id: checkout.id,
      whop_membership_id: null,
      whop_payment_id: null,
      current_period_end: null,
      cancel_at_period_end: false,
      manage_url: null,
      updated_at: new Date().toISOString(),
    });
    return { purchaseUrl: checkout.purchase_url };
  } catch (error) {
    await db.upsertHostingSubscription({
      user_id: userId,
      plan_key: planKey,
      status: "checkout_failed",
      whop_product_id: env.WHOP_HOSTING_PRODUCT_ID,
      whop_plan_id: planId,
      whop_checkout_configuration_id: null,
      whop_membership_id: null,
      whop_payment_id: null,
      current_period_end: null,
      cancel_at_period_end: false,
      manage_url: null,
      updated_at: new Date().toISOString(),
    }).catch(() => null);
    throw error;
  }
}
