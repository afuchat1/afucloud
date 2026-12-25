/**
 * Daily plan sweep.
 *
 * Enforcement also runs whenever a person opens their projects, but a lapsed
 * subscription has to stop serving even when nobody is looking, so the cron
 * applies every account's plan once a day — to API projects and hosted sites.
 */
import type { Env } from "../types";
import type { createDbClient } from "./db";
import { enforceProjectPauses } from "./project-access";
import { enforceHostingSitePauses } from "./hosting-access";

/** Bounds one cron run; the next run continues with the remaining accounts. */
const MAX_ACCOUNTS_PER_RUN = 500;

export async function runProjectPlanSweep(env: Env, db: ReturnType<typeof createDbClient>) {
  const [projectRows, siteRows] = await Promise.all([
    db.getProjectsForPlanSweep(),
    db.getHostingSitesForPlanSweep().catch(() => []),
  ]);
  const userIds = [...new Set([
    ...projectRows.map(row => row.user_id),
    ...siteRows.map(row => row.user_id),
  ])].slice(0, MAX_ACCOUNTS_PER_RUN);
  let paused = 0;
  for (const userId of userIds) {
    const [projects, sites] = await Promise.all([
      enforceProjectPauses(db, env, userId).catch(() => null),
      enforceHostingSitePauses(db, env, userId).catch(() => null),
    ]);
    paused += (projects?.paused ?? 0) + (sites?.paused ?? 0);
  }
  return { accounts: userIds.length, paused };
}
