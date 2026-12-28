/**
 * Plan enforcement for API projects.
 *
 * `enforceProjectPauses` is what makes the plan real: a project the current
 * plan no longer allows is paused here, and a paused project answers every
 * API-key request with 402 (see the auth middleware). Resuming is always a
 * person's decision, so nothing in this file unpauses a project.
 *
 * Projects belong to an organization, so both the projects counted and the
 * bytes used are the organization's, while the plan itself comes from the
 * account that pays for it.
 */
import { projectsToPause, type PlanGate } from "@workspace/hosting-core";
import type { Env } from "../types";
import type { createDbClient } from "./db";
import { getOrganizationEntitlements, planHasExpired } from "./billing";
import { AFUCLOUD_PLAN_LIMITS, AFUCLOUD_PLAN_NAMES } from "./ecosystem-plans";

type Db = ReturnType<typeof createDbClient>;

export type ProjectAccess = {
  gate: PlanGate;
  projects: any[];
  usageBytes: number;
};

/**
 * What the organization's current plan allows right now. Shared by API projects
 * and hosted sites so both stop serving under exactly the same rules.
 */
export async function planGateFor(
  db: Db,
  env: Env,
  organizationId: string,
): Promise<{ gate: PlanGate; planKey: keyof typeof AFUCLOUD_PLAN_LIMITS; usageBytes: number }> {
  const [entitlements, usageBytes] = await Promise.all([
    getOrganizationEntitlements(db, env, organizationId),
    db.getAccountStorageUsed(organizationId).catch(() => 0),
  ]);
  // A lapsed subscription drops the organization to the free allowance; what it
  // paid for no longer applies, but its own plan limits do.
  const expired = planHasExpired(entitlements.subscription);
  const limits = expired ? AFUCLOUD_PLAN_LIMITS.free : entitlements.tier.limits;
  return {
    gate: {
      planName: expired ? AFUCLOUD_PLAN_NAMES.free : entitlements.tier.name,
      limit: limits.projects,
      expired,
      overUsage: usageBytes >= limits.storageBytes,
    },
    planKey: expired ? "free" : entitlements.tierKey,
    usageBytes,
  };
}

export async function projectAccess(db: Db, env: Env, organizationId: string): Promise<ProjectAccess> {
  const [{ gate, usageBytes }, projects] = await Promise.all([
    planGateFor(db, env, organizationId),
    db.getProjects(organizationId),
  ]);
  return { gate, projects, usageBytes };
}

/** Pauses every project the current plan no longer allows. Never resumes one. */
export async function enforceProjectPauses(db: Db, env: Env, organizationId: string) {
  const access = await projectAccess(db, env, organizationId);
  const toPause = projectsToPause(access.projects, access.gate);
  const pausedAt = new Date().toISOString();
  if (toPause.length > 0) {
    await Promise.all(toPause.map(project =>
      db.updateProject(project.id, { paused_at: pausedAt, pause_reason: project.reason }),
    ));
  }
  // The rows were read before the update, so the pause is applied here too and
  // the list the dashboard renders already shows what just happened.
  const reasonById = new Map(toPause.map(project => [project.id, project.reason]));
  return {
    ...access,
    projects: access.projects.map(project =>
      reasonById.has(project.id)
        ? { ...project, paused_at: pausedAt, pause_reason: reasonById.get(project.id) ?? null }
        : project,
    ),
    paused: toPause.length,
  };
}
