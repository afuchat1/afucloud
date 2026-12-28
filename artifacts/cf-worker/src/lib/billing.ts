import type { Env } from "../types";
import type { createDbClient } from "./db";
import {
  AFUCHAT_TIER_FOR_AFUCLOUD_PLAN,
  AFUCLOUD_PLAN_LIMITS,
  AFUCLOUD_PLAN_NAMES,
  ECOSYSTEM_PRODUCTS,
  FALLBACK_AFUCHAT_PLANS,
  ecosystemPlan,
  planKeyForRank,
  tierRank,
  type AfuchatPlanRow,
} from "./ecosystem-plans";

type Db = ReturnType<typeof createDbClient>;
export type TierKey = "free" | "pro" | "business";

export const BILLING_TIERS = {
  free: {
    key: "free" as const,
    name: "Free",
    description: "For trying AfuCloud and small projects.",
    monthlyPriceUsd: 0,
    limits: {
      projects: 2,
      storageContainers: 2,
      apiKeys: 3,
      maxFileSizeBytes: 10 * 1024 * 1024,
      storageBytes: 2 * 1024 * 1024 * 1024,
    },
  },
  pro: {
    key: "pro" as const,
    name: "Pro",
    description: "For individual developers running production projects.",
    monthlyPriceUsd: 12,
    limits: {
      projects: 10,
      storageContainers: 25,
      apiKeys: 50,
      maxFileSizeBytes: 100 * 1024 * 1024,
      storageBytes: 100 * 1024 * 1024 * 1024,
    },
  },
  business: {
    key: "business" as const,
    name: "Business",
    description: "For teams managing multiple production projects.",
    monthlyPriceUsd: 39,
    limits: {
      projects: 50,
      storageContainers: 100,
      apiKeys: 250,
      maxFileSizeBytes: 250 * 1024 * 1024,
      storageBytes: 500 * 1024 * 1024 * 1024,
    },
  },
} as const;

const PAID_ACCESS_STATUSES = new Set(["active", "trialing", "past_due", "canceling"]);
const WHOP_API = "https://api.whop.com/api/v1";
// This is the last API version that supports filtering payments by checkout configuration.
const WHOP_PAYMENT_LIST_API_VERSION = "2026-08-31";

export class BillingError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
  }
}

export function isTierKey(value: unknown): value is Exclude<TierKey, "free"> {
  return value === "pro" || value === "business";
}

export function tierForKey(value: unknown) {
  if (value === "pro" || value === "business") return BILLING_TIERS[value];
  return BILLING_TIERS.free;
}

export function hasPaidAccess(status: unknown): boolean {
  return typeof status === "string" && PAID_ACCESS_STATUSES.has(status.toLowerCase());
}

/**
 * True when a subscription the account used to pay for has lapsed. A checkout
 * that was never finished is not an expired plan: that account is simply on the
 * free plan.
 */
export function planHasExpired(subscription: any | null): boolean {
  if (!subscription) return false;
  const status = String(subscription.status ?? "").toLowerCase();
  if (status === "pending_payment" || status === "creating_checkout") return false;
  if (!hasPaidAccess(status)) return true;
  const periodEnd = subscription.current_period_end ? Date.parse(subscription.current_period_end) : NaN;
  return Number.isFinite(periodEnd) && periodEnd <= Date.now();
}

/**
 * True only when the account's plan really lapsed. One active AfuChat or
 * Engagera AI plan covers AfuCloud too, so a finished AfuCloud subscription
 * must never downgrade an account that still holds a plan from another Afu
 * product: it keeps that plan's limits instead of the free ones.
 */
export function planLapsed(subscription: any | null, ecosystem: { subscription?: unknown } | null): boolean {
  return planHasExpired(subscription) && !ecosystem?.subscription;
}

function whopConfigured(env: Env): boolean {
  return Boolean(
    env.WHOP_API_KEY &&
    env.WHOP_COMPANY_ID &&
    env.WHOP_PRODUCT_ID &&
    env.WHOP_PRO_PLAN_ID &&
    env.WHOP_BUSINESS_PLAN_ID,
  );
}

export async function whopRequest(
  env: Env,
  path: string,
  method: "GET" | "POST",
  body?: unknown,
  apiVersionDate?: string,
  keepEnvelope = false,
): Promise<any> {
  if (!whopConfigured(env)) {
    throw new BillingError("AfuCloud billing is not configured yet.", 503);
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
      typeof message === "string" ? message : "Whop could not verify the AfuCloud subscription.",
      status,
    );
  }
  if (keepEnvelope) return payload;
  return payload?.data ?? payload?.result ?? payload;
}

export function paymentPlanId(payment: any): string | null {
  const planId = payment?.plan?.id ?? payment?.plan_id ?? payment?.line_items?.[0]?.plan_id;
  return typeof planId === "string" ? planId : null;
}

export async function findPaidPayment(env: Env, subscription: any): Promise<any | null> {
  if (!subscription.whop_checkout_configuration_id || !subscription.whop_plan_id) return null;

  const query = new URLSearchParams({
    company_id: env.WHOP_COMPANY_ID!,
    "checkout_configuration_ids[]": subscription.whop_checkout_configuration_id,
  });
  const payload = await whopRequest(
    env,
    `/payments?${query.toString()}`,
    "GET",
    undefined,
    WHOP_PAYMENT_LIST_API_VERSION,
  );
  const payments = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
  const matchingPayments = payments.filter((item: any) =>
    item.checkout_configuration_id === subscription.whop_checkout_configuration_id ||
    item.checkout_configuration?.id === subscription.whop_checkout_configuration_id,
  );
  const payment = matchingPayments.find((item: any) =>
    ["paid", "succeeded", "complete", "completed"].includes(
      String(item.status ?? item.state ?? "").toLowerCase(),
    ),
  );
  if (!payment) return null;

  const paymentAccountId = payment.company?.id
    ?? payment.account?.id
    ?? payment.account_id
    ?? payment.company_id;
  if (paymentAccountId && paymentAccountId !== env.WHOP_COMPANY_ID) {
    throw new BillingError("The Whop payment belongs to a different account.", 409);
  }
  if (paymentPlanId(payment) !== subscription.whop_plan_id) {
    throw new BillingError("The Whop payment does not match this AfuCloud subscription.", 409);
  }
  return payment;
}

export function membershipAccountId(membership: any): string | null {
  const id = membership?.account?.id
    ?? membership?.company?.id
    ?? membership?.account_id
    ?? membership?.company_id;
  return typeof id === "string" ? id : null;
}

export function membershipProductId(membership: any): string | null {
  const id = membership?.product?.id ?? membership?.product_id;
  return typeof id === "string" ? id : null;
}

/**
 * Whop creates a trialing membership before it creates a paid payment record.
 * Reconcile those memberships by account, product, plan, and server-authored
 * AfuCloud user metadata; never infer ownership from the checkout redirect.
 */
async function findAccessMembership(
  env: Env,
  userId: string,
  subscription: any,
): Promise<{ id: string; planId: string; tierKey: Exclude<TierKey, "free">; checkoutConfigurationId: string | null } | null> {
  const plans = [
    { tierKey: "business" as const, planId: env.WHOP_BUSINESS_PLAN_ID },
    { tierKey: "pro" as const, planId: env.WHOP_PRO_PLAN_ID },
  ].filter((plan): plan is { tierKey: Exclude<TierKey, "free">; planId: string } =>
    typeof plan.planId === "string" && plan.planId.length > 0,
  );

  for (const plan of plans) {
    let after: string | undefined;
    let pageCount = 0;

    while (pageCount < 25) {
      const query = new URLSearchParams({
        account_id: env.WHOP_COMPANY_ID!,
        first: "100",
        order: "created_at",
        direction: "desc",
      });
      query.append("product_ids[]", env.WHOP_PRODUCT_ID!);
      query.append("plan_ids[]", plan.planId);
      for (const status of PAID_ACCESS_STATUSES) {
        query.append("statuses[]", status);
      }
      if (after) query.set("after", after);

      const payload = await whopRequest(
        env,
        `/memberships?${query.toString()}`,
        "GET",
        undefined,
        undefined,
        true,
      );
      const memberships = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload)
          ? payload
          : [];
      const membership = memberships.find((item: any) =>
        (() => {
          const metadataUserId = item.metadata?.afucloud_user_id;
          const checkoutMatches = typeof subscription.whop_checkout_configuration_id === "string" &&
            item.checkout_configuration_id === subscription.whop_checkout_configuration_id;
          const metadataMatches = metadataUserId === userId;
          // Whop normally carries checkout metadata onto the membership. The
          // saved checkout ID is also a server-authored binding for this user,
          // so it can safely recover memberships when that metadata is absent.
          return metadataMatches || (metadataUserId == null && checkoutMatches);
        })() &&
        typeof item.id === "string" &&
        item.id.startsWith("mem_") &&
        hasPaidAccess(item.status) &&
        paymentPlanId(item) === plan.planId &&
        membershipProductId(item) === env.WHOP_PRODUCT_ID &&
        membershipAccountId(item) === env.WHOP_COMPANY_ID,
      );

      if (membership) {
        const checkoutId = membership.checkout_configuration_id
          ?? membership.checkout_configuration?.id
          ?? null;
        return {
          id: membership.id,
          planId: plan.planId,
          tierKey: plan.tierKey,
          checkoutConfigurationId: typeof checkoutId === "string" ? checkoutId : null,
        };
      }

      const pageInfo = payload?.page_info;
      if (!pageInfo?.has_next_page) {
        after = undefined;
        break;
      }
      if (typeof pageInfo.end_cursor !== "string" || !pageInfo.end_cursor) {
        throw new BillingError("Whop returned an incomplete membership page.", 502);
      }
      after = pageInfo.end_cursor;
      pageCount += 1;
    }

    if (after) {
      throw new BillingError("Could not finish checking Whop memberships. Refresh and try again.", 503);
    }
  }

  return null;
}

async function verifyMembership(env: Env, membershipId: string, subscription: any): Promise<any> {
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
  if (productId && productId !== env.WHOP_PRODUCT_ID) {
    throw new BillingError("The membership does not belong to AfuCloud.", 409);
  }
  if (planId && planId !== subscription.whop_plan_id) {
    throw new BillingError("The membership does not match the selected AfuCloud plan.", 409);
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
    throw new BillingError("The membership does not match this AfuCloud checkout.", 409);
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

/**
 * An AfuCloud subscription includes AfuChat premium. Whop stays the access
 * authority; an active membership is mirrored into the AfuChat plan row the
 * AfuChat app reads. A grant failure never blocks AfuCloud entitlements.
 */
async function grantAfuchatPremium(
  db: Db,
  userId: string,
  subscription: any,
  currentPeriodEnd: string | null,
) {
  if (!hasPaidAccess(subscription?.status)) return;
  const afuchatTier = AFUCHAT_TIER_FOR_AFUCLOUD_PLAN[subscription?.tier_key as "pro" | "business"];
  if (!afuchatTier) return;

  try {
    const plans = await db.getAfuchatPlans();
    const plan = plans.find(row => (row.tier ?? "").toLowerCase() === afuchatTier);
    if (!plan?.id) return;
    const days = Number(plan.duration_days) > 0 ? Number(plan.duration_days) : 30;
    const fallbackExpiry = new Date(Date.now() + days * 86_400_000).toISOString();
    await db.grantAfuchatSubscription(userId, plan.id, currentPeriodEnd ?? fallbackExpiry);
  } catch (error) {
    console.error("[billing] AfuChat premium grant failed", error);
  }
}

async function persistVerifiedMembership(
  db: Db,
  env: Env,
  organizationId: string,
  userId: string,
  subscription: any,
  membershipId: string,
  paymentId?: string | null,
) {
  const verified = await verifyMembership(env, membershipId, subscription);
  const saved = await db.upsertBillingSubscription({
    organization_id: organizationId,
    user_id: userId,
    tier_key: subscription.tier_key,
    status: verified.status,
    whop_plan_id: subscription.whop_plan_id,
    whop_checkout_configuration_id: subscription.whop_checkout_configuration_id,
    whop_membership_id: membershipId,
    whop_payment_id: paymentId === undefined ? subscription.whop_payment_id ?? null : paymentId,
    current_period_end: verified.current_period_end,
    cancel_at_period_end: verified.cancel_at_period_end,
    manage_url: verified.manage_url,
    updated_at: new Date().toISOString(),
  });
  await grantAfuchatPremium(db, userId, saved ?? subscription, verified.current_period_end);
  return saved;
}

/**
 * Whop remains the access authority. Paid payments and active memberships
 * verify against the exact account, plan, product, and authenticated AfuCloud
 * user before they are linked to a local subscription.
 */
export async function resolveSubscription(
  db: Db,
  env: Env,
  organizationId: string,
  userId: string,
): Promise<any | null> {
  const subscription = await db.getBillingSubscription(organizationId);
  if (!subscription) return null;
  // The plan pays for the organization; the membership belongs to whoever
  // bought it, so it keeps verifying against that account.
  const payerId = subscription.user_id ?? userId;

  if (subscription.whop_membership_id) {
    const verified = await verifyMembership(env, subscription.whop_membership_id, subscription);
    const saved = await db.upsertBillingSubscription({
      ...subscription,
      organization_id: organizationId,
      status: verified.status,
      current_period_end: verified.current_period_end,
      cancel_at_period_end: verified.cancel_at_period_end,
      manage_url: verified.manage_url,
      updated_at: new Date().toISOString(),
    });
    await grantAfuchatPremium(db, payerId, saved ?? subscription, verified.current_period_end);
    return saved;
  }

  const payment = await findPaidPayment(env, subscription);
  if (payment) {
    const membershipId = payment.membership_id ?? payment.membership?.id;
    if (typeof membershipId === "string") {
      return await persistVerifiedMembership(
        db,
        env,
        organizationId,
        payerId,
        subscription,
        membershipId,
        payment.id ?? null,
      );
    }
  }

  const accessMembership = await findAccessMembership(env, payerId, subscription);
  if (!accessMembership) return subscription;

  const membershipSubscription = {
    ...subscription,
    tier_key: accessMembership.tierKey,
    whop_plan_id: accessMembership.planId,
    whop_checkout_configuration_id: accessMembership.checkoutConfigurationId,
  };
  return await persistVerifiedMembership(
    db,
    env,
    organizationId,
    payerId,
    membershipSubscription,
    accessMembership.id,
    null,
  );
}

/**
 * The single subscription a user holds across AfuChat, Engagera AI and
 * AfuCloud. AfuChat's plans are the source of truth and are read read-only;
 * AfuCloud adds its own features and quotas to each of them.
 */
export async function getEcosystemSummary(db: Db, userId: string) {
  const [planRows, subscriptions] = await Promise.all([
    db.getAfuchatPlans().catch(() => [] as AfuchatPlanRow[]),
    db.getAfuchatSubscriptions(userId).catch(() => [] as any[]),
  ]);
  const rows: AfuchatPlanRow[] = planRows.length > 0 ? planRows : FALLBACK_AFUCHAT_PLANS;

  let best: { row: AfuchatPlanRow; subscription: any } | null = null;
  for (const subscription of subscriptions) {
    const row = rows.find(candidate => candidate.id === subscription.plan_id);
    if (!row) continue;
    if (!best || tierRank(row.tier) > tierRank(best.row.tier)) best = { row, subscription };
  }

  return {
    products: ECOSYSTEM_PRODUCTS,
    plans: rows.map(ecosystemPlan),
    subscription: best ? {
      planKey: ecosystemPlan(best.row).key,
      name: best.row.name,
      tier: best.row.tier,
      status: "active",
      startedAt: best.subscription.started_at ?? null,
      expiresAt: best.subscription.expires_at ?? null,
      source: "afuchat",
      covers: ECOSYSTEM_PRODUCTS.map(product => product.key),
    } : null,
    upgradeUrl: "https://www.afuchat.com",
  };
}

/**
 * The plan that pays for an organization. The subscription belongs to the
 * organization itself; the AfuChat plan that can cover it is read from the
 * account that pays for it — the one recorded on the subscription, or the
 * organization's creator while it has none.
 */
export async function getOrganizationEntitlements(db: Db, env: Env, organizationId: string) {
  const [stored, creatorId] = await Promise.all([
    db.getBillingSubscription(organizationId).catch(() => null),
    db.getOrganizationBillingUserId(organizationId).catch(() => null),
  ]);
  const payerId = stored?.user_id ?? creatorId;
  if (!payerId) throw new BillingError("This organization has no billing account.", 403);
  const [subscription, ecosystem] = await Promise.all([
    whopConfigured(env) ? resolveSubscription(db, env, organizationId, payerId) : stored,
    getEcosystemSummary(db, payerId).catch(() => null),
  ]);
  // Whop plans stay honoured for existing subscribers; the highest of the two
  // wins so one AfuChat plan never lowers an AfuCloud subscription.
  const whopTierKey = hasPaidAccess(subscription?.status) ? subscription.tier_key : "free";
  const rank = Math.max(tierRank(whopTierKey), tierRank(ecosystem?.subscription?.tier));
  const tierKey = planKeyForRank(rank);
  return {
    subscription,
    ecosystem,
    // A lapsed AfuCloud subscription only drops the account to Free when no
    // other Afu product plan covers it.
    expired: planLapsed(subscription, ecosystem),
    tierKey,
    tier: { key: tierKey, name: AFUCLOUD_PLAN_NAMES[tierKey], limits: AFUCLOUD_PLAN_LIMITS[tierKey] },
  };
}



export function publicSubscription(subscription: any | null) {
  if (!subscription) return null;
  return {
    tierKey: subscription.tier_key,
    status: subscription.status,
    currentPeriodEnd: subscription.current_period_end ?? null,
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    manageUrl: subscription.manage_url ?? null,
    checkoutPending: subscription.status === "pending_payment" || subscription.status === "creating_checkout",
  };
}

export async function createSubscriptionCheckout(
  db: Db,
  env: Env,
  organizationId: string,
  userId: string,
  tierKey: Exclude<TierKey, "free">,
): Promise<{ purchaseUrl: string }> {
  if (!whopConfigured(env)) {
    throw new BillingError("AfuCloud checkout is not configured yet.", 503);
  }

  const existing = await resolveSubscription(db, env, organizationId, userId);
  if (hasPaidAccess(existing?.status)) {
    throw new BillingError("Manage or cancel your current Whop subscription before starting another plan.", 409);
  }

  if (existing?.status === "pending_payment" && existing.whop_checkout_configuration_id) {
    if (existing.tier_key !== tierKey) {
      throw new BillingError("Finish or refresh your pending checkout before choosing a different plan.", 409);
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
    throw new BillingError("Your existing Whop checkout is still pending. Refresh your subscription before retrying.", 409);
  }

  if (existing?.status === "creating_checkout") {
    const updatedAt = Date.parse(existing.updated_at ?? "");
    if (!Number.isFinite(updatedAt) || Date.now() - updatedAt < 2 * 60 * 1000) {
      throw new BillingError("Your checkout is still being prepared. Wait a moment, then refresh.", 409);
    }
  }

  const planId = tierKey === "pro" ? env.WHOP_PRO_PLAN_ID! : env.WHOP_BUSINESS_PLAN_ID!;
  await db.upsertBillingSubscription({
    organization_id: organizationId,
    // The account that started this checkout pays for it, so a member with
    // billing access can take over an organization's plan.
    user_id: userId,
    tier_key: tierKey,
    status: "creating_checkout",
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
    const checkout = await whopRequest(env, "/checkout_configurations", "POST", {
      plan_id: planId,
      redirect_url: redirect.toString(),
      metadata: {
        afucloud_user_id: userId,
        afucloud_organization_id: organizationId,
        afucloud_tier: tierKey,
      },
    });
    if (typeof checkout?.id !== "string" || typeof checkout?.purchase_url !== "string") {
      throw new BillingError("Whop did not return a hosted checkout link.", 502);
    }

    await db.upsertBillingSubscription({
      organization_id: organizationId,
      user_id: userId,
      tier_key: tierKey,
      status: "pending_payment",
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
    await db.upsertBillingSubscription({
      organization_id: organizationId,
      user_id: userId,
      tier_key: tierKey,
      status: "checkout_failed",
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