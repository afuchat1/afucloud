/**
 * Plan enforcement for hosted sites.
 *
 * Every limit here comes from the AfuCloud Hosting plan in
 * `@workspace/hosting-core` — the same numbers the Cloud Hosting docs and the
 * dashboard pricing show:
 *
 *   sites kept active, custom domains, and builds per month.
 *
 * The plan is the higher of the account's paid hosting subscription and the
 * allowance its active cloud plan includes, so hosting follows the same tiers
 * as the rest of the account.
 *
 * `enforceHostingSitePauses` applies the site allowance the same way API
 * projects work: when the hosting plan lapses or shrinks, only the newest sites
 * stay active and the rest pause. A paused site keeps its repository, builds and
 * domains, but refuses new deployments until its owner resumes it.
 *
 * Nothing here ever resumes a site on its own — resuming is a person's choice,
 * so they can swap which site uses an active slot.
 */
import { activeProjects, projectsToPause, type PlanGate } from "@workspace/hosting-core";
import type { Env } from "../types";
import type { createDbClient } from "./db";
import { planHasExpired } from "./billing";
import { getCloudflarePlatformAccessToken } from "./cloudflare-account-token";
import { ensureWorkerPlatformHostname } from "./cloudflare-workers";
import { ensurePlatformHostingTarget, releasePlatformHostnameFromPages } from "./hosting-dns";
import { pauseHostedSite } from "./hosting-pause";
import {
  hostingEntitlement,
  hostingTierRank,
  resolveHostingSubscription,
  startOfMonth,
  type HostingEntitlement,
} from "./hosting-billing";

type Db = ReturnType<typeof createDbClient>;

/** Sites this worker instance already tried to take down, so failures are retried once per instance. */
const takenDownAttempted = new Set<string>();

export type HostingSite = {
  id: string;
  user_id: string;
  organization_id: string;
  created_at: string | null;
  paused_at: string | null;
  /** Set once the paused site's addresses stopped serving the site. */
  serving_paused_at?: string | null;
};

export type HostingSiteAccess = {
  gate: PlanGate;
  sites: HostingSite[];
  entitlement: HostingEntitlement;
};

/** A hosting plan limit the account has reached, reported as 402/429 to the dashboard. */
export class HostingLimitError extends Error {
  constructor(message: string, readonly status = 402) {
    super(message);
  }
}

/**
 * The stored hosting subscription, reconciled with Whop only while a checkout is
 * still settling, so a normal request never waits on the payment provider.
 */
async function hostingSubscriptionForAccess(db: Db, env: Env, userId: string) {
  const stored = await db.getHostingSubscription(userId).catch(() => null);
  const settling = stored?.status === "pending_payment" || stored?.status === "creating_checkout";
  if (!settling) return stored;
  return resolveHostingSubscription(db, env, userId).catch(() => stored);
}

export async function hostingSiteAccess(db: Db, env: Env, userId: string): Promise<HostingSiteAccess> {
  const [subscription, sites, includedTierRank] = await Promise.all([
    hostingSubscriptionForAccess(db, env, userId),
    db.getHostingSitesForUser(userId),
    hostingTierRank(db, userId),
  ]);
  const entitlement = hostingEntitlement(subscription, includedTierRank);
  return {
    gate: {
      planName: entitlement.plan.name,
      limit: entitlement.plan.projects,
      // A lapsed paid plan pauses the sites it no longer covers.
      expired: Boolean(subscription) && planHasExpired(subscription),
      // Image storage is a cloud-plan quota; hosted output has its own allowance.
      overUsage: false,
    },
    sites,
    entitlement,
  };
}

/** Pauses every hosted site the current plan no longer allows. Never resumes one. */
export async function enforceHostingSitePauses(db: Db, env: Env, userId: string) {
  const access = await hostingSiteAccess(db, env, userId);
  const toPause = projectsToPause(access.sites, access.gate);
  const pausedAt = new Date().toISOString();
  if (toPause.length > 0) {
    await Promise.all(toPause.map(site =>
      db.updateHostingSitePause(site.id, userId, { paused_at: pausedAt, pause_reason: site.reason }),
    ));
  }
  // A paused site stops serving, so every paused site that has not been taken
  // down yet is taken down here — the ones this run just paused, and the ones
  // paused before their serving was stopped.
  const reasonById = new Map(toPause.map(site => [site.id, site.reason]));
  const pausedSites = access.sites
    .map(site =>
      reasonById.has(site.id)
        ? { ...site, paused_at: pausedAt, pause_reason: reasonById.get(site.id) ?? null }
        : site,
    )
    .filter(site => site.paused_at && !site.serving_paused_at);
  // Taking a site down needs its provider project, which the plan list does not
  // carry, so each site is read in full before it is paused. A site whose
  // provider call failed is retried by the next worker instance rather than by
  // every dashboard load, so a provider outage never slows the hosting page.
  const toTakeDown = pausedSites.filter(site => !takenDownAttempted.has(site.id));
  if (toTakeDown.length > 0) {
    toTakeDown.forEach(site => takenDownAttempted.add(site.id));
    const pausedProjects = await Promise.all(
      toTakeDown.map(site => db.getHostingProject(site.id, site.organization_id).catch(() => null)),
    );
    await Promise.all(pausedProjects.filter(Boolean).map(project => pauseHostedSite(env, db, project)));
  }
  // The rows were read before the update, so the pause is applied here too and
  // the list the dashboard renders already shows what just happened.
  return {
    ...access,
    sites: access.sites.map(site =>
      reasonById.has(site.id)
        ? { ...site, paused_at: pausedAt, pause_reason: reasonById.get(site.id) ?? null }
        : site,
    ),
    paused: toPause.length,
  };
}

/** Sites this worker instance already published on their stored AfuCloud address. */
const addressPublished = new Set<string>();

/**
 * Attaches each site's stored AfuCloud address, e.g. `preview-honeybee.afuchat.com`.
 *
 * A site created before addresses were readable still answers on the address
 * derived from its provider project name — the one carrying the organization
 * fragment and a random suffix. This publishes the readable address the
 * dashboard shows, so the two never disagree. It runs once per site per worker
 * instance, and a site with no stored address is left alone.
 */
export async function ensureHostingSiteAddresses(db: Db, env: Env, sites: HostingSite[]): Promise<number> {
  const pending = sites.filter(site => !addressPublished.has(site.id));
  if (pending.length === 0) return 0;
  const token = getCloudflarePlatformAccessToken(env);
  const projects = await Promise.all(
    pending.map(site => db.getHostingProject(site.id, site.organization_id).catch(() => null)),
  );
  let published = 0;
  for (const project of projects.filter(Boolean)) {
    if (!project.platform_hostname) continue;
    addressPublished.add(project.id);
    // A site on AfuCloud's own server answers on the server itself, so it has no
    // provider hostname to attach and nothing here to reconcile.
    if (project.provider === "vps") continue;
    try {
      if (project.runtime === "worker") {
        await releasePlatformHostnameFromPages(
          token,
          env,
          project.provider_account_id,
          project.provider_project_name,
          project.platform_hostname,
        ).catch(() => {});
        await ensureWorkerPlatformHostname(
          token,
          env,
          project.provider_account_id,
          project.provider_project_name,
          project.platform_hostname,
        );
      } else {
        await ensurePlatformHostingTarget(
          token,
          env,
          project.provider_account_id,
          project.provider_project_name,
          project.platform_hostname,
        );
      }
      published += 1;
    } catch {
      // The old address keeps serving; the next pass tries again.
      addressPublished.delete(project.id);
    }
  }
  return published;
}

function plural(count: number, one: string, many: string) {
  return count === 1 ? one : many;
}

/** Refuses a new site once the hosting plan's active site allowance is used up. */
export async function assertHostingSiteAllowance(db: Db, env: Env, userId: string) {
  const access = await hostingSiteAccess(db, env, userId);
  const active = activeProjects(access.sites).length;
  if (active >= access.gate.limit) {
    const plan = access.entitlement.plan;
    throw new HostingLimitError(
      `Your ${plan.name} hosting plan keeps ${plan.projects} ${plural(plan.projects, "site", "sites")} active. ` +
        "Pause a site or upgrade your hosting plan to add another.",
    );
  }
  return access;
}

/** Refuses a custom domain once the hosting plan's domain allowance is used up. */
export async function assertHostingDomainAllowance(db: Db, env: Env, userId: string, needed = 1) {
  const [subscription, connected, includedTierRank] = await Promise.all([
    hostingSubscriptionForAccess(db, env, userId),
    db.countHostingDomainsForUser(userId),
    hostingTierRank(db, userId),
  ]);
  const plan = hostingEntitlement(subscription, includedTierRank).plan;
  if (connected + needed > plan.customDomains) {
    throw new HostingLimitError(
      `Your ${plan.name} hosting plan includes ${plan.customDomains} custom ` +
        `${plural(plan.customDomains, "domain", "domains")}. Remove one or upgrade your hosting plan.`,
    );
  }
  return plan;
}

/** Refuses a build once the hosting plan's monthly build allowance is used up. */
export async function assertBuildAllowance(db: Db, env: Env, userId: string) {
  const [subscription, builds, includedTierRank] = await Promise.all([
    hostingSubscriptionForAccess(db, env, userId),
    db.countHostingDeploymentsForUserSince(userId, startOfMonth()),
    hostingTierRank(db, userId),
  ]);
  const plan = hostingEntitlement(subscription, includedTierRank).plan;
  if (builds >= plan.buildsPerMonth) {
    throw new HostingLimitError(
      `Your ${plan.name} hosting plan includes ${plan.buildsPerMonth.toLocaleString("en-US")} builds per month. ` +
        "Upgrade your hosting plan to keep building this month.",
      429,
    );
  }
  return plan;
}
