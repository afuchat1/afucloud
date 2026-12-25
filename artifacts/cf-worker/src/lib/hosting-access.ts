/**
 * Plan enforcement for hosted sites.
 *
 * `enforceHostingSitePauses` applies the same plan rules as API projects: when
 * the subscription lapses, or the plan shrinks, only the newest sites stay
 * active and the rest pause. A paused site keeps its repository, builds and
 * domains, but refuses new deployments until its owner resumes it.
 *
 * Nothing here ever resumes a site on its own — resuming is a person's choice,
 * so they can swap which site uses an active slot.
 */
import { projectsToPause, type PlanGate } from "@workspace/hosting-core";
import type { Env } from "../types";
import type { createDbClient } from "./db";
import { AFUCLOUD_HOSTING_SITE_LIMITS } from "./ecosystem-plans";
import { planGateFor } from "./project-access";

type Db = ReturnType<typeof createDbClient>;

export type HostingSite = {
  id: string;
  user_id: string;
  organization_id: string;
  created_at: string | null;
  paused_at: string | null;
};

export type HostingSiteAccess = {
  gate: PlanGate;
  sites: HostingSite[];
};

export async function hostingSiteAccess(db: Db, env: Env, userId: string): Promise<HostingSiteAccess> {
  const [{ gate, planKey }, sites] = await Promise.all([
    planGateFor(db, env, userId),
    db.getHostingSitesForUser(userId),
  ]);
  // Hosted sites follow the Cloud Hosting plan allowances, which differ from the
  // API project count on the same plan.
  return { gate: { ...gate, limit: AFUCLOUD_HOSTING_SITE_LIMITS[planKey] }, sites };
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
  // The rows were read before the update, so the pause is applied here too and
  // the list the dashboard renders already shows what just happened.
  const reasonById = new Map(toPause.map(site => [site.id, site.reason]));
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
