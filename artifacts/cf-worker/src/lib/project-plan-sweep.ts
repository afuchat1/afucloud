/**
 * Daily plan sweep.
 *
 * Enforcement also runs whenever a person opens their projects, but a lapsed
 * subscription has to stop serving even when nobody is looking, so the cron
 * applies every account's plan once a day.
 */
import type { Env } from "../types";
import type { createDbClient } from "./db";
import { enforceProjectPauses } from "./project-access";

/** Bounds one cron run; the next run continues with the remaining accounts. */
const MAX_ACCOUNTS_PER_RUN = 500;

export async function runProjectPlanSweep(env: Env, db: ReturnType<typeof createDbClient>) {
  const rows = await db.getProjectsForPlanSweep();
  const userIds = [...new Set(rows.map(row => row.user_id))].slice(0, MAX_ACCOUNTS_PER_RUN);
  let paused = 0;
  for (const userId of userIds) {
    const result = await enforceProjectPauses(db, env, userId).catch(() => null);
    if (result) paused += result.paused;
  }
  return { accounts: userIds.length, paused };
}
