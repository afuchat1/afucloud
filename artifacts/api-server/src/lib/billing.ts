import { count, eq, sql } from "drizzle-orm";
import {
  apiKeysTable,
  billingSubscriptionsTable,
  db,
  imagesTable,
  organizationsTable,
  projectsTable,
  storageContainersTable,
} from "@workspace/db";
import {
  AFUCHAT_TIER_FOR_AFUCLOUD_PLAN,
  AFUCLOUD_PLAN_LIMITS,
  ECOSYSTEM_PRODUCTS,
  FALLBACK_AFUCHAT_PLANS,
  ecosystemPlan,
  planKeyForRank,
  tierRank,
  type AfuchatPlanRow,
} from "./ecosystem-plans";

type PaidTierKey = "pro" | "business";
type BillingEnvironment = Record<string, string | undefined>;
type SubscriptionRow = typeof billingSubscriptionsTable.$inferSelect;

const WHOP_API = "https://api.whop.com/api/v1";
const WHOP_PAYMENT_LIST_API_VERSION = "2026-08-31";
const PAID_ACCESS_STATUSES = new Set(["active", "trialing", "past_due", "canceling"]);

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

export class BillingError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
    this.name = "BillingError";
  }
}

export function isTierKey(value: unknown): value is PaidTierKey {
  return value === "pro" || value === "business";
}

function hasPaidAccess(status: unknown): boolean {
  return typeof status === "string" && PAID_ACCESS_STATUSES.has(status.toLowerCase());
}

/**
 * True when a subscription the account used to pay for has lapsed. A checkout
 * that was never finished is not an expired plan: that account is simply on the
 * free plan.
 */
export function planHasExpired(subscription: { status?: string | null; currentPeriodEnd?: string | null } | null): boolean {
  if (!subscription) return false;
  const status = String(subscription.status ?? "").toLowerCase();
  if (status === "pending_payment" || status === "creating_checkout") return false;
  if (!hasPaidAccess(status)) return true;
  const periodEnd = subscription.currentPeriodEnd ? Date.parse(subscription.currentPeriodEnd) : NaN;
  return Number.isFinite(periodEnd) && periodEnd <= Date.now();
}

/**
 * True only when the account's plan really lapsed. One active AfuChat or
 * Engagera AI plan covers AfuCloud too, so a finished AfuCloud subscription
 * must never downgrade an account that still holds a plan from another Afu
 * product: it keeps that plan's limits instead of the free ones.
 */
export function planLapsed(
  subscription: { status?: string | null; currentPeriodEnd?: string | null } | null,
  ecosystem: { subscription?: unknown } | null,
): boolean {
  return planHasExpired(subscription) && !ecosystem?.subscription;
}

function billingConfigured(env: BillingEnvironment): boolean {
  return Boolean(
    env.WHOP_API_KEY &&
    env.WHOP_COMPANY_ID &&
    env.WHOP_PRODUCT_ID &&
    env.WHOP_PRO_PLAN_ID &&
    env.WHOP_BUSINESS_PLAN_ID,
  );
}

async function whopRequest(
  env: BillingEnvironment,
  path: string,
  method: "GET" | "POST",
  body?: unknown,
  apiVersionDate?: string,
  keepEnvelope = false,
): Promise<any> {
  if (!billingConfigured(env)) {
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

function paymentPlanId(payment: any): string | null {
  const planId = payment?.plan?.id ?? payment?.plan_id ?? payment?.line_items?.[0]?.plan_id;
  return typeof planId === "string" ? planId : null;
}

function membershipAccountId(membership: any): string | null {
  const id = membership?.account?.id
    ?? membership?.company?.id
    ?? membership?.account_id
    ?? membership?.company_id;
  return typeof id === "string" ? id : null;
}

function membershipProductId(membership: any): string | null {
  const id = membership?.product?.id ?? membership?.product_id;
  return typeof id === "string" ? id : null;
}

function asDate(value: unknown): Date | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

async function getSubscription(organizationId: string): Promise<SubscriptionRow | null> {
  const [subscription] = await db
    .select()
    .from(billingSubscriptionsTable)
    .where(eq(billingSubscriptionsTable.organizationId, organizationId))
    .limit(1);
  return subscription ?? null;
}

async function saveSubscription(input: {
  organizationId: string;
  userId: string;
  tierKey: PaidTierKey;
  status: string;
  whopPlanId: string | null;
  whopCheckoutConfigurationId: string | null;
  whopMembershipId: string | null;
  whopPaymentId: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  manageUrl: string | null;
}): Promise<SubscriptionRow | null> {
  const updatedAt = new Date();
  const [subscription] = await db
    .insert(billingSubscriptionsTable)
    .values({ ...input, updatedAt })
    .onConflictDoUpdate({
      // One plan per organization: paying again replaces the plan the
      // organization already had, and records whoever paid this time.
      target: billingSubscriptionsTable.organizationId,
      set: { ...input, updatedAt },
    })
    .returning();
  return subscription ?? null;
}

async function findPaidPayment(env: BillingEnvironment, subscription: SubscriptionRow): Promise<any | null> {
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
  const matchingPayments = payments.filter((item: any) =>
    item.checkout_configuration_id === subscription.whopCheckoutConfigurationId ||
    item.checkout_configuration?.id === subscription.whopCheckoutConfigurationId,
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
  if (paymentPlanId(payment) !== subscription.whopPlanId) {
    throw new BillingError("The Whop payment does not match this AfuCloud subscription.", 409);
  }
  return payment;
}

async function findAccessMembership(
  env: BillingEnvironment,
  userId: string,
  subscription: SubscriptionRow,
): Promise<{
  id: string;
  planId: string;
  tierKey: PaidTierKey;
  checkoutConfigurationId: string | null;
} | null> {
  const plans = [
    { tierKey: "business" as const, planId: env.WHOP_BUSINESS_PLAN_ID },
    { tierKey: "pro" as const, planId: env.WHOP_PRO_PLAN_ID },
  ].filter((plan): plan is { tierKey: PaidTierKey; planId: string } =>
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
      for (const status of PAID_ACCESS_STATUSES) query.append("statuses[]", status);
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
          const checkoutMatches = typeof subscription.whopCheckoutConfigurationId === "string" &&
            item.checkout_configuration_id === subscription.whopCheckoutConfigurationId;
          return metadataUserId === userId || (metadataUserId == null && checkoutMatches);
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

async function verifyMembership(
  env: BillingEnvironment,
  membershipId: string,
  subscription: Pick<SubscriptionRow, "userId" | "tierKey" | "whopPlanId" | "whopCheckoutConfigurationId">,
): Promise<{
  status: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  manageUrl: string | null;
}> {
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
  if (planId && planId !== subscription.whopPlanId) {
    throw new BillingError("The membership does not match the selected AfuCloud plan.", 409);
  }
  const linkedUserId = membership?.metadata?.afucloud_user_id;
  if (typeof linkedUserId === "string" && linkedUserId !== subscription.userId) {
    throw new BillingError("The Whop membership is linked to a different AfuCloud account.", 409);
  }
  if (
    membership?.checkout_configuration_id &&
    subscription.whopCheckoutConfigurationId &&
    membership.checkout_configuration_id !== subscription.whopCheckoutConfigurationId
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
    currentPeriodEnd: asDate(membership?.current_period_end ?? membership?.renewal_period_end),
    cancelAtPeriodEnd: Boolean(membership?.cancel_at_period_end),
    manageUrl: typeof membership?.manage_url === "string" ? membership.manage_url : null,
  };
}

/**
 * An AfuCloud subscription includes AfuChat premium. Whop stays the access
 * authority; an active membership is mirrored into the AfuChat plan row the
 * AfuChat app reads. A grant failure never blocks AfuCloud entitlements.
 */
async function grantAfuchatPremium(userId: string, subscription: SubscriptionRow | null) {
  if (!subscription || !hasPaidAccess(subscription.status) || !isTierKey(subscription.tierKey)) return;
  const afuchatTier = AFUCHAT_TIER_FOR_AFUCLOUD_PLAN[subscription.tierKey];

  try {
    const planResult = await db.execute(sql`
      select id, duration_days
      from public.subscription_plans
      where lower(coalesce(tier, '')) = ${afuchatTier} and coalesce(is_active, true)
      order by acoin_price asc
      limit 1
    `);
    const plan = ((planResult as unknown as { rows?: { id: string; duration_days: number | null }[] }).rows ?? [])[0];
    if (!plan?.id) return;

    const existing = await db.execute(sql`
      select id
      from public.user_subscriptions
      where user_id = ${userId} and plan_id = ${plan.id}
        and coalesce(is_active, true) and expires_at > now()
      limit 1
    `);
    if (((existing as unknown as { rows?: { id: string }[] }).rows ?? []).length > 0) return;

    const days = Number(plan.duration_days) > 0 ? Number(plan.duration_days) : 30;
    const expiresAt = subscription.currentPeriodEnd ?? new Date(Date.now() + days * 86_400_000);
    await db.execute(sql`
      insert into public.user_subscriptions (user_id, plan_id, started_at, expires_at, is_active, acoin_paid)
      values (${userId}, ${plan.id}, now(), ${expiresAt}, true, 0)
    `);
  } catch (error) {
    console.error("[billing] AfuChat premium grant failed", error);
  }
}

async function persistVerifiedMembership(
  env: BillingEnvironment,
  organizationId: string,
  userId: string,
  subscription: SubscriptionRow,
  membershipId: string,
  paymentId?: string | null,
): Promise<SubscriptionRow | null> {
  const verified = await verifyMembership(env, membershipId, subscription);
  if (!isTierKey(subscription.tierKey)) {
    throw new BillingError("The stored AfuCloud plan is invalid.", 409);
  }
  const saved = await saveSubscription({
    organizationId,
    userId,
    tierKey: subscription.tierKey,
    status: verified.status,
    whopPlanId: subscription.whopPlanId,
    whopCheckoutConfigurationId: subscription.whopCheckoutConfigurationId,
    whopMembershipId: membershipId,
    whopPaymentId: paymentId === undefined ? subscription.whopPaymentId : paymentId,
    currentPeriodEnd: verified.currentPeriodEnd,
    cancelAtPeriodEnd: verified.cancelAtPeriodEnd,
    manageUrl: verified.manageUrl,
  });
  await grantAfuchatPremium(userId, saved ?? subscription);
  return saved;
}

async function resolveSubscription(
  env: BillingEnvironment,
  organizationId: string,
  userId: string,
): Promise<SubscriptionRow | null> {
  const subscription = await getSubscription(organizationId);
  if (!subscription) return null;

  if (subscription.whopMembershipId) {
    const verified = await verifyMembership(env, subscription.whopMembershipId, subscription);
    if (!isTierKey(subscription.tierKey)) {
      throw new BillingError("The stored AfuCloud plan is invalid.", 409);
    }
    const saved = await saveSubscription({
      organizationId,
      // The membership belongs to whoever paid for this plan, not to whoever
      // is looking at the organization's billing page.
      userId: subscription.userId,
      tierKey: subscription.tierKey,
      status: verified.status,
      whopPlanId: subscription.whopPlanId,
      whopCheckoutConfigurationId: subscription.whopCheckoutConfigurationId,
      whopMembershipId: subscription.whopMembershipId,
      whopPaymentId: subscription.whopPaymentId,
      currentPeriodEnd: verified.currentPeriodEnd,
      cancelAtPeriodEnd: verified.cancelAtPeriodEnd,
      manageUrl: verified.manageUrl,
    });
    await grantAfuchatPremium(subscription.userId, saved ?? subscription);
    return saved;
  }

  const payment = await findPaidPayment(env, subscription);
  const paymentMembershipId = payment?.membership_id ?? payment?.membership?.id;
  if (typeof paymentMembershipId === "string") {
    return persistVerifiedMembership(
      env,
      organizationId,
      subscription.userId,
      subscription,
      paymentMembershipId,
      payment.id ?? null,
    );
  }

  const accessMembership = await findAccessMembership(env, subscription.userId, subscription);
  if (!accessMembership) return subscription;
  const candidate = {
    ...subscription,
    tierKey: accessMembership.tierKey,
    whopPlanId: accessMembership.planId,
    whopCheckoutConfigurationId: accessMembership.checkoutConfigurationId,
  };
  const verified = await verifyMembership(env, accessMembership.id, candidate);
  return saveSubscription({
    organizationId,
    userId: subscription.userId,
    tierKey: accessMembership.tierKey,
    status: verified.status,
    whopPlanId: accessMembership.planId,
    whopCheckoutConfigurationId: accessMembership.checkoutConfigurationId,
    whopMembershipId: accessMembership.id,
    whopPaymentId: subscription.whopPaymentId,
    currentPeriodEnd: verified.currentPeriodEnd,
    cancelAtPeriodEnd: verified.cancelAtPeriodEnd,
    manageUrl: verified.manageUrl,
  });
}

function publicSubscription(subscription: SubscriptionRow | null) {
  if (!subscription) return null;
  return {
    tierKey: subscription.tierKey,
    status: subscription.status,
    currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
    cancelAtPeriodEnd: Boolean(subscription.cancelAtPeriodEnd),
    manageUrl: subscription.manageUrl ?? null,
    checkoutPending: subscription.status === "pending_payment" || subscription.status === "creating_checkout",
  };
}

/**
 * The single subscription a user holds across AfuChat, Engagera AI and
 * AfuCloud. AfuChat's plans are the source of truth and are read read-only;
 * AfuCloud adds its own features and quotas to each of them.
 */
async function getEcosystemSummary(userId: string) {
  let planRows: AfuchatPlanRow[] = [];
  let subscriptions: any[] = [];
  try {
    const plansResult = await db.execute(sql`
      select id, name, description, acoin_price, duration_days, features, tier
      from public.subscription_plans
      where coalesce(is_active, true)
      order by acoin_price asc
    `);
    planRows = (plansResult as unknown as { rows?: AfuchatPlanRow[] }).rows ?? [];
    const subscriptionsResult = await db.execute(sql`
      select plan_id, started_at, expires_at
      from public.user_subscriptions
      where user_id = ${userId} and coalesce(is_active, true) and expires_at > now()
      order by expires_at desc
    `);
    subscriptions = (subscriptionsResult as unknown as { rows?: any[] }).rows ?? [];
  } catch {
    planRows = [];
    subscriptions = [];
  }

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
 * Rank of the AfuChat plan that covers an account. The cloud plan allowance and
 * the hosting it includes both follow this, so hosting never sits on the Free
 * allowance while the account pays for a plan.
 */
export async function getEcosystemTierRank(userId: string): Promise<number> {
  const ecosystem = await getEcosystemSummary(userId).catch(() => null);
  return tierRank(ecosystem?.subscription?.tier);
}

/**
 * The plan and usage an account or an organization holds.
 *
 * Plan and subscription stay account-scoped: one person pays, so the billing
 * user is the one Whop knows. Usage, however, follows the resources: an
 * organization's projects, containers and keys all count toward the same
 * allowance no matter which member created them.
 */
async function billingSummaryFor(organizationId: string, billingUserId: string) {
  // Without Whop credentials the stored row is the last verified state.
  const subscription = billingConfigured(process.env)
    ? await resolveSubscription(process.env, organizationId, billingUserId)
    : await getSubscription(organizationId);
  const ecosystem = await getEcosystemSummary(billingUserId);
  const whopTier = hasPaidAccess(subscription?.status) && isTierKey(subscription?.tierKey)
    ? subscription.tierKey
    : "free";
  // Whop plans stay honoured for existing subscribers; the highest of the two
  // wins so one AfuChat plan never lowers an AfuCloud subscription.
  const currentTier = planKeyForRank(Math.max(tierRank(whopTier), tierRank(ecosystem.subscription?.tier)));
  // The organization owns both the plan and the resources it pays for.
  const projectScope = eq(projectsTable.organizationId, organizationId);
  const containerScope = eq(storageContainersTable.organizationId, organizationId);
  const [projects, containers, keyCounts, storageTotals] = await Promise.all([
    db.select({ id: projectsTable.id }).from(projectsTable).where(projectScope),
    db.select({ id: storageContainersTable.id }).from(storageContainersTable).where(containerScope),
    db.select({ value: count() }).from(apiKeysTable)
      .innerJoin(projectsTable, eq(apiKeysTable.projectId, projectsTable.id))
      .where(projectScope),
    // Trashed images still occupy storage until the Recycle Bin is emptied,
    // so every row counts toward the organization-wide quota.
    db.select({ value: sql<number>`coalesce(sum(${imagesTable.size}), 0)` }).from(imagesTable)
      .innerJoin(projectsTable, eq(imagesTable.projectId, projectsTable.id))
      .where(projectScope),
  ]);

  const visibleSubscription = publicSubscription(subscription);
  return {
    currentTier,
    subscription: visibleSubscription,
    // A lapsed AfuCloud subscription only drops the account to Free when no
    // other Afu product plan covers it.
    expired: planLapsed(visibleSubscription, ecosystem),
    checkoutConfigured: billingConfigured(process.env),
    usage: {
      projects: projects.length,
      storageContainers: containers.length,
      apiKeys: Number(keyCounts[0]?.value ?? 0),
      storageBytes: Number(storageTotals[0]?.value ?? 0),
    },
    limits: AFUCLOUD_PLAN_LIMITS[currentTier],
    plans: Object.values(BILLING_TIERS),
    ecosystem,
  };
}

/**
 * The account the organization's billing page reports for: the one that pays
 * for it, falling back to the account that created the organization while it
 * has no subscription of its own.
 */
export async function getOrganizationBillingUserId(organizationId: string): Promise<string | null> {
  const subscription = await getSubscription(organizationId);
  if (subscription?.userId) return subscription.userId;
  const [organization] = await db
    .select({ createdBy: organizationsTable.createdBy })
    .from(organizationsTable)
    .where(eq(organizationsTable.id, organizationId))
    .limit(1);
  return organization?.createdBy ?? null;
}

/**
 * The plan and usage of an organization. The plan belongs to the organization
 * itself; the usage is everything it owns, whoever created it.
 */
export async function getOrganizationBillingSummary(organizationId: string) {
  const billingUserId = await getOrganizationBillingUserId(organizationId);
  if (!billingUserId) {
    throw new BillingError("This organization has no billing account.", 403);
  }
  return billingSummaryFor(organizationId, billingUserId);
}

export async function createSubscriptionCheckout(
  organizationId: string,
  userId: string,
  tierKey: PaidTierKey,
): Promise<{ purchaseUrl: string }> {
  const env = process.env;
  if (!billingConfigured(env)) {
    throw new BillingError("AfuCloud checkout is not configured yet.", 503);
  }

  const existing = await resolveSubscription(env, organizationId, userId);
  if (hasPaidAccess(existing?.status)) {
    throw new BillingError("Manage or cancel your current Whop subscription before starting another plan.", 409);
  }

  if (existing?.status === "pending_payment" && existing.whopCheckoutConfigurationId) {
    if (existing.tierKey !== tierKey) {
      throw new BillingError("Finish or refresh your pending checkout before choosing a different plan.", 409);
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
    throw new BillingError("Your existing Whop checkout is still pending. Refresh your subscription before retrying.", 409);
  }

  if (existing?.status === "creating_checkout") {
    const updatedAt = existing.updatedAt?.getTime() ?? Number.NaN;
    if (!Number.isFinite(updatedAt) || Date.now() - updatedAt < 2 * 60 * 1000) {
      throw new BillingError("Your checkout is still being prepared. Wait a moment, then refresh.", 409);
    }
  }

  const planId = tierKey === "pro" ? env.WHOP_PRO_PLAN_ID! : env.WHOP_BUSINESS_PLAN_ID!;
  const reset = {
    organizationId,
    // The account that started this checkout pays for it, so a member with
    // billing access can take over an organization's plan.
    userId,
    tierKey,
    status: "creating_checkout",
    whopPlanId: null,
    whopCheckoutConfigurationId: null,
    whopMembershipId: null,
    whopPaymentId: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    manageUrl: null,
  } satisfies Parameters<typeof saveSubscription>[0];
  await saveSubscription(reset);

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

    await saveSubscription({
      ...reset,
      status: "pending_payment",
      whopPlanId: planId,
      whopCheckoutConfigurationId: checkout.id,
    });
    return { purchaseUrl: checkout.purchase_url };
  } catch (error) {
    await saveSubscription({
      ...reset,
      status: "checkout_failed",
      whopPlanId: planId,
    }).catch(() => null);
    throw error;
  }
}
