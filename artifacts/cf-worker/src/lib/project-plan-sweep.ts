/**
 * Daily plan sweep.
 *
 * Enforcement also runs whenever a person opens their projects, but a lapsed
 * subscription has to stop serving even when nobody is looking, so the cron
 * applies every plan once a day — to the API projects of every organization and
 * to every account's hosted sites.
 */
import type { Env } from "../types";
import type { createDbClient } from "./db";
import { enforceProjectPauses } from "./project-access";
import { enforceHostingSitePauses, ensureHostingSiteAddresses } from "./hosting-access";

/** Bounds one cron run; the next run continues with the remaining tenants. */
const MAX_ACCOUNTS_PER_RUN = 500;
/** Addresses published per run, so the sweep never spends a whole cron on them. */
const MAX_ADDRESSES_PER_RUN = 50;

export async function runProjectPlanSweep(env: Env, db: ReturnType<typeof createDbClient>) {
  const [projectRows, siteRows] = await Promise.all([
    db.getProjectsForPlanSweep(),
    db.getHostingSitesForPlanSweep().catch(() => []),
  ]);
  // API projects are counted per organization; hosted sites still belong to the
  // account that deployed them.
  const organizationIds = [...new Set(projectRows.map(row => row.organization_id).filter(Boolean))]
    .slice(0, MAX_ACCOUNTS_PER_RUN);
  const userIds = [...new Set(siteRows.map(row => row.user_id))].slice(0, MAX_ACCOUNTS_PER_RUN);
  let paused = 0;
  for (const organizationId of organizationIds) {
    const projects = await enforceProjectPauses(db, env, organizationId).catch(() => null);
    paused += projects?.paused ?? 0;
  }
  for (const userId of userIds) {
    const sites = await enforceHostingSitePauses(db, env, userId).catch(() => null);
    paused += sites?.paused ?? 0;
  }
  // Sites created before addresses were readable are published on the address
  // the dashboard shows, so nobody is left with the internal provider hostname.
  const published = await ensureHostingSiteAddresses(
    db,
    env,
    siteRows.slice(0, MAX_ADDRESSES_PER_RUN).map(row => ({
      id: row.id,
      user_id: row.user_id,
      organization_id: row.organization_id,
      created_at: row.created_at,
      paused_at: row.paused_at,
    })),
  ).catch(() => 0);
  return { organizations: organizationIds.length, accounts: userIds.length, paused, published };
}
