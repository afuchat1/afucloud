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
import { getOrganizationEntitlements } from "./billing";
import { setProjectPauseMarker } from "./project-pause-marker";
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
  // A lapsed subscription drops the organization to the free allowance only
  // when no other Afu product plan covers the account; what it paid for no
  // longer applies, but the plan it still holds elsewhere does.
  const expired = entitlements.expired;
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

/**
 * Projects this worker instance has already marked for the CDN. A marker lives
 * in the bucket, not in the database, so it is only written again when a new
 * instance starts or the project is paused again.
 */
const markedForCdn = new Set<string>();

function pausedWithoutMarker(projects: any[]): string[] {
  return projects
    .filter(project => project.paused_at && !markedForCdn.has(project.id))
    .map(project => project.id);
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
  // The CDN cannot read the database, so a paused project has to stop serving
  // its images there as well: the ones this run just paused, and the ones
  // paused before their marker existed. Markers already written by this worker
  // instance are skipped, so opening the dashboard never rewrites them all.
  const marked = [...new Set([...toPause.map(project => project.id), ...pausedWithoutMarker(access.projects)])];
  // Only a marker the bucket accepted is remembered, so a rejected write is
  // retried on the next run instead of being skipped for this instance's life.
  const written = await Promise.all(marked.map(async projectId => ({
    projectId,
    ok: await setProjectPauseMarker(env, projectId, true),
  })));
  written.filter(result => result.ok).forEach(result => markedForCdn.add(result.projectId));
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
