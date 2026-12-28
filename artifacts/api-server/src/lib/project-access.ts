/**
 * Plan enforcement for API projects.
 *
 * `enforceProjectPauses` is what makes the plan real: a project the current
 * plan no longer allows is paused here, and a paused project answers every
 * API-key request with 402 (see requireAuth). Resuming is always a person's
 * decision, so nothing in this file unpauses a project.
 *
 * Projects belong to an organization, so the plan and the projects both come
 * from the organization the request acts in: a project is never judged by the
 * plan of whoever happened to create it.
 */
import { and, eq } from "drizzle-orm";
import { db, projectsTable } from "@workspace/db";
import { projectsToPause, type PlanGate } from "@workspace/hosting-core";
import { getOrganizationBillingSummary } from "./billing";
import { AFUCLOUD_PLAN_LIMITS, AFUCLOUD_PLAN_NAMES } from "./ecosystem-plans";
import { setProjectPauseMarker } from "./project-pause-marker";

type ProjectRow = typeof projectsTable.$inferSelect;

export type ProjectAccess = {
  gate: PlanGate;
  projects: ProjectRow[];
};

export async function projectAccess(organizationId: string): Promise<ProjectAccess> {
  const [summary, projects] = await Promise.all([
    getOrganizationBillingSummary(organizationId),
    db.select().from(projectsTable).where(eq(projectsTable.organizationId, organizationId)),
  ]);
  // A lapsed subscription drops the account to the free allowance only when no
  // other Afu product plan covers the account; what it paid for no longer
  // applies, but the plan it still holds elsewhere does.
  const expired = summary.expired;
  const planKey: keyof typeof AFUCLOUD_PLAN_LIMITS = expired ? "free" : summary.currentTier;
  const limits = AFUCLOUD_PLAN_LIMITS[planKey];
  return {
    gate: {
      planName: AFUCLOUD_PLAN_NAMES[planKey],
      limit: limits.projects,
      expired,
      overUsage: summary.usage.storageBytes >= limits.storageBytes,
    },
    projects,
  };
}

/** Pauses every project the current plan no longer allows. Never resumes one. */
export async function enforceProjectPauses(organizationId: string): Promise<ProjectAccess & { paused: number }> {
  const access = await projectAccess(organizationId);
  const toPause = projectsToPause(
    access.projects.map(project => ({
      id: project.id,
      created_at: project.createdAt ? new Date(project.createdAt).toISOString() : null,
      paused_at: project.pausedAt ? new Date(project.pausedAt).toISOString() : null,
    })),
    access.gate,
  );
  const pausedAt = new Date();
  if (toPause.length > 0) {
    await Promise.all(toPause.map(project =>
      db.update(projectsTable)
        .set({ pausedAt, pauseReason: project.reason })
        .where(and(eq(projectsTable.id, project.id), eq(projectsTable.organizationId, organizationId))),
    ));
  }
  // The CDN cannot read the database, so every project the plan just paused has
  // to stop serving its images there as well.
  await Promise.all(toPause.map(project => setProjectPauseMarker(project.id, true)));
  // The rows were read before the update, so the pause is applied here too and
  // the list the dashboard renders already shows what just happened.
  const reasonById = new Map(toPause.map(project => [project.id, project.reason]));
  return {
    ...access,
    projects: access.projects.map(project =>
      reasonById.has(project.id)
        ? { ...project, pausedAt, pauseReason: reasonById.get(project.id) ?? null }
        : project,
    ),
    paused: toPause.length,
  };
}
