/**
 * Plan-based project pausing.
 *
 * A paused project keeps all of its data but refuses every request made with
 * its API keys. The policy is pure so the Cloudflare Worker and the Express API
 * apply exactly the same rules:
 *
 *  - losing the subscription drops the account back to the free allowance, so
 *    only that many projects stay active and the rest pause,
 *  - going over the plan's storage allowance pauses every project,
 *  - a person can always pause one project by hand and unpause another.
 *
 * Nothing here ever resumes a project on its own: what stays active is the
 * newest work, and the person decides the rest.
 */

export type PauseReason = "plan_expired" | "plan_limit" | "usage_limit" | "manual";

export type PlanProject = {
  id: string;
  created_at: string | null;
  paused_at: string | null;
};

export type PlanGate = {
  /** Plan name shown to the person, e.g. "Free". */
  planName: string;
  /** How many projects the account may keep active right now. */
  limit: number;
  /** The paid subscription lapsed, so the plan's own allowance no longer applies. */
  expired: boolean;
  /** Account storage is at or over the plan's allowance. */
  overUsage: boolean;
};

export function activeProjects(projects: PlanProject[]): PlanProject[] {
  return projects.filter(project => !project.paused_at);
}

/**
 * The projects that must pause now, with the reason shown in the dashboard.
 * Newest projects keep serving when a plan shrinks, so a downgrade pauses the
 * older work instead of the one just built.
 */
export function projectsToPause(
  projects: PlanProject[],
  gate: PlanGate,
): Array<{ id: string; reason: PauseReason }> {
  const active = activeProjects(projects);
  if (gate.overUsage) {
    return active.map(project => ({ id: project.id, reason: "usage_limit" as const }));
  }
  const newestFirst = [...active].sort((left, right) =>
    String(right.created_at ?? "").localeCompare(String(left.created_at ?? "")),
  );
  const keep = new Set(newestFirst.slice(0, Math.max(0, gate.limit)).map(project => project.id));
  const reason: PauseReason = gate.expired ? "plan_expired" : "plan_limit";
  return active.filter(project => !keep.has(project.id)).map(project => ({ id: project.id, reason }));
}

/** Why a paused project cannot be resumed right now, or null when it can. */
export function resumeBlocker(gate: PlanGate, activeCount: number): string | null {
  if (gate.overUsage) {
    return "Your account is over its storage limit. Free up space or upgrade to unpause projects.";
  }
  if (activeCount >= gate.limit) {
    const projects = gate.limit === 1 ? "project" : "projects";
    return `Your ${gate.planName} plan keeps ${gate.limit} ${projects} active. Pause another project first.`;
  }
  return null;
}
