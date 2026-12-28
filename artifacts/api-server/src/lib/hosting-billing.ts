/**
 * AfuCloud Hosting billing for the Express API.
 *
 * An active AfuCloud cloud plan includes hosting: Standard covers Starter, Pro
 * covers Business and Platinum covers Agency, and a bigger hosting plan can be
 * bought on its own through the separate Whop hosting product. The account's
 * allowance is the higher of the two. The quotas come from
 * `@workspace/hosting-core`'s HOSTING_PLANS, which mirrors the Cloud Hosting
 * docs, so the plan a customer is sold is the plan the platform enforces.
 */
import { and, count, eq, gte } from "drizzle-orm";
import {
  db,
  hostingDeploymentsTable,
  hostingDomainsTable,
  hostingProjectsTable,
  hostingSubscriptionsTable,
} from "@workspace/db";
import {
  HOSTING_PLANS,
  hostingPlanForKey,
  hostingPlanKeyForTierRank,
  hostingPlanRank,
  isPaidHostingPlanKey,
  type PaidHostingPlanKey,
} from "@workspace/hosting-core";
import { BillingError, getEcosystemTierRank } from "./billing";

type BillingEnvironment = Record<string, string | undefined>;
type HostingSubscriptionRow = typeof hostingSubscriptionsTable.$inferSelect;

const WHOP_API = "https://api.whop.com/api/v1";
const WHOP_PAYMENT_LIST_API_VERSION = "2026-08-31";
const PAID_ACCESS_STATUSES = new Set(["active", "trialing", "past_due", "canceling"]);

function hasPaidAccess(status: unknown): boolean {
  return typeof status === "string" && PAID_ACCESS_STATUSES.has(status.toLowerCase());
}

/** First moment of the current calendar month, in UTC. */
export function startOfMonth(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * Public Whop identifiers for the AfuCloud Hosting product — the same values the
 * Worker's `wrangler.toml` carries. They are not secrets; the WHOP_HOSTING_*
 * vars override them, so another Whop store can be pointed at without a code
 * change.
 */
const DEFAULT_HOSTING_PRODUCT_ID = "prod_X52zPSxCFYtYq";
const DEFAULT_HOSTING_PLAN_IDS: Record<PaidHostingPlanKey, string> = {
  starter: "plan_kxNi7tPy12K79",
  business: "plan_wyKFACfm7EGL9",
  agency: "plan_5MwpcuFEA06xb",
};

export function hostingProductId(env: BillingEnvironment): string {
  return env.WHOP_HOSTING_PRODUCT_ID ?? DEFAULT_HOSTING_PRODUCT_ID;
}

export function hostingPlanId(env: BillingEnvironment, planKey: PaidHostingPlanKey): string {
  if (planKey === "starter") return env.WHOP_HOSTING_STARTER_PLAN_ID ?? DEFAULT_HOSTING_PLAN_IDS.starter;
  if (planKey === "business") return env.WHOP_HOSTING_BUSINESS_PLAN_ID ?? DEFAULT_HOSTING_PLAN_IDS.business;
  return env.WHOP_HOSTING_AGENCY_PLAN_ID ?? DEFAULT_HOSTING_PLAN_IDS.agency;
}

export function hostingCheckoutConfigured(env: BillingEnvironment): boolean {
  return Boolean(env.WHOP_API_KEY && env.WHOP_COMPANY_ID);
}

async function whopRequest(
  env: BillingEnvironment,
  path: string,
  method: "GET" | "POST",
  body?: unknown,
  apiVersionDate?: string,
  keepEnvelope = false,
): Promise<any> {
  if (!hostingCheckoutConfigured(env)) {
    throw new BillingError("AfuCloud Hosting checkout is not configured yet.", 503);
  }
  const response = await fetch(`${WHOP_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.WHOP_API_KEY}`,
      "Content-Type": "application/json",
      ...(apiVersionDate ? { "Api-Version-Date": apiVersionDate } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({})) as any;
  if (!response.ok) {
    const message = payload?.error?.message ?? payload?.message;
    const status = response.status >= 400 && response.status < 500 ? response.status : 502;
    throw new BillingError(
      typeof message === "string" ? message : "Whop could not verify the hosting plan.",
      status,
    );
  }
  if (keepEnvelope) return payload;
  return payload?.data ?? payload?.result ?? payload;
}

function paymentPlanId(value: any): string | null {
  const planId = value?.plan?.id ?? value?.plan_id ?? value?.line_items?.[0]?.plan_id;
  return typeof planId === "string" ? planId : null;
}

function membershipAccountId(membership: any): string | null {
  const id = membership?.account?.id ?? membership?.company?.id
    ?? membership?.account_id ?? membership?.company_id;
  return typeof id === "string" ? id : null;
}

function membershipProductId(membership: any): string | null {
  const id = membership?.product?.id ?? membership?.product_id;
  return typeof id === "string" ? id : null;
}

async function getHostingSubscription(userId: string): Promise<HostingSubscriptionRow | null> {
  const [row] = await db
    .select()
    .from(hostingSubscriptionsTable)
    .where(eq(hostingSubscriptionsTable.userId, userId))
    .limit(1);
  return row ?? null;
}

async function saveHostingSubscription(
  userId: string,
  values: Omit<typeof hostingSubscriptionsTable.$inferInsert, "userId" | "updatedAt">,
): Promise<HostingSubscriptionRow | null> {
  const updatedAt = new Date();
  const [row] = await db
    .insert(hostingSubscriptionsTable)
    .values({ userId, ...values, updatedAt })
    .onConflictDoUpdate({
      target: hostingSubscriptionsTable.userId,
      set: { ...values, updatedAt },
    })
    .returning();
  return row ?? null;
}

function asDate(value: unknown): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * The hosting plan an account is entitled to: the higher of its paid hosting
 * subscription (a lapsed one keeps no paid allowances) and the allowance its
 * active cloud plan includes.
 */
export function hostingEntitlement(subscription: HostingSubscriptionRow | null, includedTierRank = 0) {
  const periodEnd = subscription?.currentPeriodEnd ?? null;
  const lapsed = periodEnd instanceof Date && periodEnd.getTime() <= Date.now();
  const paid = Boolean(subscription) &&
    hasPaidAccess(subscription?.status) &&
    !lapsed &&
    subscription?.status !== "pending_payment" &&
    subscription?.status !== "creating_checkout";
  const subscribedKey = paid && isPaidHostingPlanKey(subscription?.planKey) ? subscription.planKey : "free";
  const planKey = hostingPlanKeyForTierRank(Math.max(hostingPlanRank(subscribedKey), includedTierRank));
  return {
    planKey,
    plan: hostingPlanForKey(planKey),
    includedByPlan: hostingPlanRank(planKey) > hostingPlanRank(subscribedKey),
  };
}

async function verifyHostingMembership(
  env: BillingEnvironment,
  membershipId: string,
  subscription: HostingSubscriptionRow,
): Promise<any> {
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
  if (productId && productId !== hostingProductId(env)) {
    throw new BillingError("The membership is not an AfuCloud Hosting plan.", 409);
  }
  if (planId && planId !== subscription.whopPlanId) {
    throw new BillingError("The membership does not match the selected hosting plan.", 409);
  }
  const linkedUserId = membership?.metadata?.afucloud_user_id;
  if (typeof linkedUserId === "string" && linkedUserId !== subscription.userId) {
    throw new BillingError("The Whop membership is linked to a different AfuCloud account.", 409);
  }

  const status = String(membership?.status ?? "unresolved").toLowerCase();
  const allowed = new Set([
    "active", "trialing", "past_due", "canceling", "paused", "completed",
    "canceled", "expired", "unresolved",
  ]);
  return {
    status: allowed.has(status) ? status : "unresolved",
    currentPeriodEnd: asDate(membership?.current_period_end ?? membership?.renewal_period_end),
    cancelAtPeriodEnd: Boolean(membership?.cancel_at_period_end),
    manageUrl: typeof membership?.manage_url === "string" ? membership.manage_url : null,
  };
}

async function persistHostingMembership(
  env: BillingEnvironment,
  subscription: HostingSubscriptionRow,
  membershipId: string,
  paymentId?: string | null,
): Promise<HostingSubscriptionRow | null> {
  const verified = await verifyHostingMembership(env, membershipId, subscription);
  return saveHostingSubscription(subscription.userId, {
    planKey: subscription.planKey,
    status: verified.status,
    whopProductId: hostingProductId(env),
    whopPlanId: subscription.whopPlanId,
    whopCheckoutConfigurationId: subscription.whopCheckoutConfigurationId,
    whopMembershipId: membershipId,
    whopPaymentId: paymentId === undefined ? subscription.whopPaymentId : paymentId,
    currentPeriodEnd: verified.currentPeriodEnd,
    cancelAtPeriodEnd: verified.cancelAtPeriodEnd,
    manageUrl: verified.manageUrl,
  });
}

async function findPaidHostingPayment(
  env: BillingEnvironment,
  subscription: HostingSubscriptionRow,
): Promise<any | null> {
  if (!subscription.whopCheckoutConfigurationId || !subscription.whopPlanId) return null;
  const query = new URLSearchParams({
    company_id: env.WHOP_COMPANY_ID!,
    "checkout_configuration_ids[]": subscription.whopCheckoutConfigurationId,
  });
  const payload = await whopRequest(
    env,
    `/payments?${query.toString()}`,
    "GET",
    undefined,
    WHOP_PAYMENT_LIST_API_VERSION,
  );
  const payments = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
  const payment = payments.find((item: any) =>
    (item.checkout_configuration_id === subscription.whopCheckoutConfigurationId ||
      item.checkout_configuration?.id === subscription.whopCheckoutConfigurationId) &&
    ["paid", "succeeded", "complete", "completed"].includes(
      String(item.status ?? item.state ?? "").toLowerCase(),
    ),
  );
  if (!payment) return null;
  const paymentAccountId = payment.company?.id ?? payment.account?.id
    ?? payment.account_id ?? payment.company_id;
  if (paymentAccountId && paymentAccountId !== env.WHOP_COMPANY_ID) {
    throw new BillingError("The Whop payment belongs to a different account.", 409);
  }
  if (paymentPlanId(payment) !== subscription.whopPlanId) {
    throw new BillingError("The Whop payment does not match this hosting plan.", 409);
  }
  return payment;
}

async function findHostingMembership(
  env: BillingEnvironment,
  userId: string,
  subscription: HostingSubscriptionRow | null,
): Promise<{ id: string; planKey: PaidHostingPlanKey; planId: string; checkoutConfigurationId: string | null } | null> {
  const candidates = (["agency", "business", "starter"] as PaidHostingPlanKey[])
    .map(planKey => ({ planKey, planId: hostingPlanId(env, planKey) }))
    .filter((plan): plan is { planKey: PaidHostingPlanKey; planId: string } => Boolean(plan.planId));

  for (const plan of candidates) {
    const query = new URLSearchParams({
      account_id: env.WHOP_COMPANY_ID!,
      first: "100",
      order: "created_at",
      direction: "desc",
    });
    query.append("product_ids[]", hostingProductId(env)!);
    query.append("plan_ids[]", plan.planId);
    for (const status of PAID_ACCESS_STATUSES) query.append("statuses[]", status);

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
      const checkoutMatches = typeof subscription?.whopCheckoutConfigurationId === "string" &&
        item.checkout_configuration_id === subscription.whopCheckoutConfigurationId;
      return (metadataUserId === userId || (metadataUserId == null && checkoutMatches)) &&
        typeof item.id === "string" &&
        item.id.startsWith("mem_") &&
        hasPaidAccess(item.status) &&
        paymentPlanId(item) === plan.planId &&
        membershipProductId(item) === hostingProductId(env) &&
        membershipAccountId(item) === env.WHOP_COMPANY_ID;
    });
    if (membership) {
      const checkoutId = membership.checkout_configuration_id
        ?? membership.checkout_configuration?.id ?? null;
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

/** Whop stays the access authority for the separately-sold hosting plan. */
export async function resolveHostingSubscription(
  env: BillingEnvironment,
  userId: string,
): Promise<HostingSubscriptionRow | null> {
  const subscription = await getHostingSubscription(userId);
  if (!hostingCheckoutConfigured(env)) return subscription;
  if (!subscription) return null;

  if (subscription.whopMembershipId) {
    const verified = await verifyHostingMembership(env, subscription.whopMembershipId, subscription);
    return saveHostingSubscription(userId, {
      planKey: subscription.planKey,
      status: verified.status,
      whopProductId: subscription.whopProductId,
      whopPlanId: subscription.whopPlanId,
      whopCheckoutConfigurationId: subscription.whopCheckoutConfigurationId,
      whopMembershipId: subscription.whopMembershipId,
      whopPaymentId: subscription.whopPaymentId,
      currentPeriodEnd: verified.currentPeriodEnd,
      cancelAtPeriodEnd: verified.cancelAtPeriodEnd,
      manageUrl: verified.manageUrl,
    });
  }

  if (subscription.whopPlanId && subscription.whopCheckoutConfigurationId) {
    const payment = await findPaidHostingPayment(env, subscription);
    const membershipId = payment?.membership_id ?? payment?.membership?.id;
    if (typeof membershipId === "string") {
      return persistHostingMembership(env, subscription, membershipId, payment?.id ?? null);
    }
  }

  const membership = await findHostingMembership(env, userId, subscription);
  if (!membership) return subscription;
  return persistHostingMembership(
    env,
    { ...subscription, planKey: membership.planKey, whopPlanId: membership.planId },
    membership.id,
    null,
  );
}

function publicHostingSubscription(subscription: HostingSubscriptionRow | null) {
  if (!subscription) return null;
  return {
    planKey: subscription.planKey,
    status: subscription.status,
    currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    manageUrl: subscription.manageUrl ?? null,
    checkoutPending: subscription.status === "pending_payment" || subscription.status === "creating_checkout",
  };
}

/** The hosting plan, its usage ceilings, and every plan, for the dashboard. */
export async function getHostingSummary(env: BillingEnvironment, userId: string) {
  const [subscription, includedTierRank] = await Promise.all([
    resolveHostingSubscription(env, userId).catch(() => null),
    getEcosystemTierRank(userId),
  ]);
  const entitlement = hostingEntitlement(subscription, includedTierRank);
  const [sites, domains, builds] = await Promise.all([
    db.select({ value: count() }).from(hostingProjectsTable)
      .where(eq(hostingProjectsTable.userId, userId)),
    db.select({ value: count() }).from(hostingDomainsTable)
      .where(eq(hostingDomainsTable.userId, userId)),
    db.select({ value: count() }).from(hostingDeploymentsTable)
      .where(and(
        eq(hostingDeploymentsTable.userId, userId),
        gte(hostingDeploymentsTable.createdAt, startOfMonth()),
      )),
  ]);
  return {
    planKey: entitlement.planKey,
    plan: entitlement.plan,
    includedByPlan: entitlement.includedByPlan,
    subscription: publicHostingSubscription(subscription),
    checkoutConfigured: hostingCheckoutConfigured(env),
    plans: Object.values(HOSTING_PLANS),
    usage: {
      projects: Number(sites[0]?.value ?? 0),
      customDomains: Number(domains[0]?.value ?? 0),
      buildsThisMonth: Number(builds[0]?.value ?? 0),
    },
  };
}

export async function createHostingCheckout(
  env: BillingEnvironment,
  userId: string,
  planKey: PaidHostingPlanKey,
): Promise<{ purchaseUrl: string }> {
  if (!hostingCheckoutConfigured(env)) {
    throw new BillingError("AfuCloud Hosting checkout is not configured yet.", 503);
  }

  const existing = await resolveHostingSubscription(env, userId);
  if (hasPaidAccess(existing?.status)) {
    throw new BillingError("Manage or cancel your current hosting plan before starting another one.", 409);
  }

  if (existing?.status === "pending_payment" && existing.whopCheckoutConfigurationId) {
    if (existing.planKey !== planKey) {
      throw new BillingError("Finish or refresh your pending hosting checkout before choosing a different plan.", 409);
    }
    const checkout = await whopRequest(
      env,
      `/checkout_configurations/${encodeURIComponent(existing.whopCheckoutConfigurationId)}`,
      "GET",
    );
    const checkoutPlanId = checkout?.plan?.id ?? checkout?.plan_id;
    if (
      checkout?.id === existing.whopCheckoutConfigurationId &&
      checkoutPlanId === existing.whopPlanId &&
      typeof checkout?.purchase_url === "string"
    ) {
      return { purchaseUrl: checkout.purchase_url };
    }
    throw new BillingError("Your existing hosting checkout is still pending. Refresh before retrying.", 409);
  }

  if (existing?.status === "creating_checkout") {
    const updatedAt = existing.updatedAt?.getTime() ?? 0;
    if (Date.now() - updatedAt < 2 * 60 * 1000) {
      throw new BillingError("Your hosting checkout is still being prepared. Wait a moment, then refresh.", 409);
    }
  }

  const planId = hostingPlanId(env, planKey);
  await saveHostingSubscription(userId, {
    planKey,
    status: "creating_checkout",
    whopProductId: hostingProductId(env),
    whopPlanId: null,
    whopCheckoutConfigurationId: null,
    whopMembershipId: null,
    whopPaymentId: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    manageUrl: null,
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

    await saveHostingSubscription(userId, {
      planKey,
      status: "pending_payment",
      whopProductId: hostingProductId(env),
      whopPlanId: planId,
      whopCheckoutConfigurationId: checkout.id,
      whopMembershipId: null,
      whopPaymentId: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      manageUrl: null,
    });
    return { purchaseUrl: checkout.purchase_url };
  } catch (error) {
    await saveHostingSubscription(userId, {
      planKey,
      status: "checkout_failed",
      whopProductId: hostingProductId(env),
      whopPlanId: planId,
      whopCheckoutConfigurationId: null,
      whopMembershipId: null,
      whopPaymentId: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      manageUrl: null,
    }).catch(() => null);
    throw error;
  }
}
