/**
 * A paused site stops serving, not just building.
 *
 * Hosted sites are published into AfuCloud's own Cloudflare Pages projects, so a
 * paused site is replaced by a one-page "paused" site in that same project: every
 * address the customer has (the platform hostname, custom domains, the provider
 * URL) then answers with the paused page instead of the site. Resuming rolls the
 * project back to the deployment that was live before the pause, so nothing has
 * to be rebuilt to serve again.
 *
 * Worker-runtime sites have no Pages project to publish a placeholder into, so
 * the site's own Worker is replaced by the same paused page: its hostnames and
 * DNS records stay attached, every address answers with the page, and resuming
 * deploys the version Cloudflare kept from before the pause. A pause therefore
 * never removes a DNS record — a paused site is a site that answers, not one
 * that fails.
 *
 * Sites on AfuCloud's own server are paused without being touched: their
 * container keeps running and Caddy, which routes their addresses to it, is
 * pointed at the same paused page instead (see `vps-pause.ts`). A resume points
 * Caddy back at the container, so a pause and a resume there are a config reload
 * rather than a rebuild or a redeploy.
 *
 * The page is the same one whatever the reason: a site a person paused and a
 * site AfuCloud paused for billing answer with the identical page, which never
 * says which of the two happened. The reason stays in the row, for the
 * dashboard, and is never rendered publicly. A billing pause also emails the
 * account, once per pause.
 *
 * `serving_paused_at` records that the site was taken down, so a site paused
 * before this existed — or a pause whose provider call failed — is taken down by
 * the next enforcement instead of staying live.
 *
 * Nothing here decides *whether* a site is paused: the database row already
 * says so, and a provider call that fails only leaves the site serving until the
 * next attempt, so every call is best-effort and never fails the pause itself.
 */
import { siteLabel } from "@workspace/hosting-core";
import type { Env } from "../types";
import type { createDbClient } from "./db";
import { cloudflarePlatformAccountId, getCloudflarePlatformAccessToken } from "./cloudflare-account-token";
import {
  createDirectUploadPagesDeployment,
  listPagesDeployments,
  rollbackPagesDeployment,
} from "./cloudflare-pages";
import {
  attachWorkerDomain,
  currentWorkerVersionId,
  deployWorkerVersion,
  ensureWorkerPlatformHostname,
  listWorkerDeployments,
  uploadPausedWorkerPage,
} from "./cloudflare-workers";
import { hostingCnameDomain } from "./hosting-dns";
import { enqueueEmailForUser } from "./email-outbox";
import { pauseVpsSite, resumeVpsSite } from "./vps-pause";
import {
  PAUSED_PAGE_DEPLOYMENT_MESSAGE,
  pausedSiteFiles,
  pausedSiteHtml,
  type PausedPageOptions,
} from "./paused-page";

type Db = ReturnType<typeof createDbClient>;

/** Reasons AfuCloud itself applied, so the account is told. */
const BILLING_PAUSE_REASONS = new Set(["plan_expired", "plan_limit", "usage_limit"]);

/**
 * The site owner's sign-up address, which the paused page offers as the contact
 * for a visitor. It is read from the shared account profile and never from the
 * public site, so a page without one simply has no contact button.
 */
async function ownerContactEmail(db: Db, userId?: string | null): Promise<string | null> {
  if (!userId) return null;
  try {
    const profile = await db.getUserById(userId);
    const email = typeof profile?.email === "string" ? profile.email.trim() : "";
    return email || null;
  } catch {
    return null;
  }
}

/**
 * What the paused page is given for one site: who to contact and which site the
 * owner should land on after signing in. Nothing here names a pause reason.
 */
async function pausedPageFor(db: Db, project: any): Promise<PausedPageOptions> {
  return {
    contactEmail: await ownerContactEmail(db, project?.user_id),
    projectId: typeof project?.id === "string" ? project.id : null,
  };
}

/**
 * Emails the account that its site stopped serving because of billing. A pause a
 * person made by hand needs no notice, and a site without an owner has nobody to
 * tell. The event key makes this once per pause, so a retried take-down never
 * sends a second email.
 */
async function notifyBillingPause(env: Env, db: Db, project: any): Promise<void> {
  const reason = typeof project?.pause_reason === "string" ? project.pause_reason : "";
  if (!BILLING_PAUSE_REASONS.has(reason) || !project?.user_id) return;
  try {
    await enqueueEmailForUser(db, {
      eventKey: `hosting_site_paused:${project.id}:${project.paused_at}`,
      userId: project.user_id,
      template: "site_paused",
      payload: {
        site: siteLabel(project.provider_project_name ?? ""),
        reason,
      },
    });
  } catch (error) {
    console.error("[AfuCloud Hosting] pause notice could not be queued", {
      projectId: project.id,
      error,
    });
  }
}

/** Cloudflare's identifier for a Pages deployment, whichever field carries it. */
function pagesDeploymentId(deployment: any): string {
  if (typeof deployment?.id === "string" && deployment.id) return deployment.id;
  return typeof deployment?.deployment_uuid === "string" ? deployment.deployment_uuid : "";
}

/** True for the deployment that carries the paused page, never for the site's own. */
function isPausedPagesDeployment(deployment: any, pausedDeploymentId: string): boolean {
  const id = pagesDeploymentId(deployment);
  if (!id) return true;
  if (pausedDeploymentId && id === pausedDeploymentId) return true;
  return deployment?.deployment_trigger?.metadata?.commit_message === PAUSED_PAGE_DEPLOYMENT_MESSAGE;
}

function providerAccountId(env: Env, project: any): string {
  return project.provider_account_id || cloudflarePlatformAccountId(env);
}

/**
 * Replaces the live site with the paused page, so no address of it serves the
 * customer's content any more. Only a site that is recorded as paused is taken
 * down, so this can be re-run safely for every paused site.
 */
export async function pauseHostedSite(env: Env, db: Db, project: any): Promise<void> {
  if (!project?.provider_project_name || !project.paused_at || project.serving_paused_at) return;
  // One page for every pause, whatever the reason: the row keeps the reason, the
  // page only says the site is unavailable.
  const page = await pausedPageFor(db, project);
  let pausedVersionId: string | null = null;
  let pausedDeploymentId: string | null = null;
  try {
    if (project.provider === "vps") {
      // A site on AfuCloud's own server keeps its container running: the pause
      // swaps the route Caddy serves for it, so nothing is rebuilt or redeployed
      // and a resume needs no new deployment either.
      await pauseVpsSite(env, project, pausedSiteHtml(page));
    } else if (project.runtime === "worker") {
      const token = getCloudflarePlatformAccessToken(env);
      // The version serving now is the one a resume has to bring back, so it is
      // read before the paused page replaces it.
      pausedVersionId = await currentWorkerVersionId(
        token,
        providerAccountId(env, project),
        project.provider_project_name,
      ).catch(() => null);
      // The site's own Worker serves the paused page, so its hostnames and DNS
      // records stay attached: the site answers as paused instead of vanishing.
      await uploadPausedWorkerPage(
        token,
        providerAccountId(env, project),
        project.provider_project_name,
        pausedSiteHtml(page),
      );
    } else {
      const token = getCloudflarePlatformAccessToken(env);
      const deployment = await createDirectUploadPagesDeployment(
        token,
        providerAccountId(env, project),
        project.provider_project_name,
        {
          branch: project.production_branch || "main",
          files: pausedSiteFiles(page),
          // The message is what a resume reads to tell the paused page from the
          // site, however many times the site has been paused.
          commitMessage: PAUSED_PAGE_DEPLOYMENT_MESSAGE,
        },
      );
      pausedDeploymentId = pagesDeploymentId(deployment) || null;
    }
    await db.updateHostingProject(project.id, project.organization_id, {
      serving_paused_at: new Date().toISOString(),
      ...(pausedVersionId ? { paused_worker_version_id: pausedVersionId } : {}),
      ...(pausedDeploymentId ? { paused_pages_deployment_id: pausedDeploymentId } : {}),
    });
  } catch (error) {
    console.error("[AfuCloud Hosting] paused site is still serving", {
      projectId: project.id,
      error,
    });
    return;
  }
  // The site has stopped serving, so the account can be told why.
  await notifyBillingPause(env, db, project);
}

/**
 * Attaches the site's own domains to its Worker again, so the addresses the
 * customer uses answer once the site is resumed. A hostname AfuCloud cannot
 * attach back is recorded as pending instead of staying marked as serving, which
 * is what it was before the pause took it away.
 */
async function restoreWorkerCustomDomains(env: Env, db: Db, project: any, token: string): Promise<void> {
  const domains = await db.getHostingDomains(project.id, project.organization_id).catch(() => [] as any[]);
  for (const domain of domains ?? []) {
    const hostname = typeof domain?.hostname === "string" ? domain.hostname : "";
    if (!hostname) continue;
    try {
      const attached = await attachWorkerDomain(token, providerAccountId(env, project), {
        hostname,
        service: project.provider_project_name,
        zoneName: hostingCnameDomain(env),
      });
      await db.updateHostingDomain(domain.id, project.organization_id, {
        verification_status: "verified",
        ssl_status: "active",
        provider_domain_id: attached.id ?? domain.provider_domain_id,
        updated_at: new Date().toISOString(),
      });
    } catch (error) {
      console.error("[AfuCloud Hosting] resumed site domain could not be attached", {
        projectId: project.id,
        hostname,
        error,
      });
      await db.updateHostingDomain(domain.id, project.organization_id, {
        verification_status: "pending",
        ssl_status: "pending",
        updated_at: new Date().toISOString(),
      }).catch(() => {});
    }
  }
}

/**
 * Deploys the version the site served before the pause again. A paused site does
 * not publish, so the paused page is the newest deployment and the one before it
 * is the site itself; Cloudflare kept both versions, so nothing is rebuilt.
 */
async function restoreWorkerSiteVersion(env: Env, project: any, token: string): Promise<void> {
  const accountId = providerAccountId(env, project);
  let versionId = typeof project.paused_worker_version_id === "string" ? project.paused_worker_version_id : "";
  if (!versionId) {
    // A site paused before the version was recorded has only its deployment
    // order to go on: the paused page is the newest deployment, the site the one
    // before it.
    const deployments = await listWorkerDeployments(token, accountId, project.provider_project_name);
    versionId = deployments
      .slice(1)
      .map(deployment => deployment.versions?.find(version => version.version_id)?.version_id)
      .find(Boolean) ?? "";
  }
  if (!versionId) {
    throw new Error("the paused page is the only version of this site");
  }
  await deployWorkerVersion(token, accountId, project.provider_project_name, versionId);
  // The site is only back once that version is the one serving. A deploy the
  // provider accepted without putting it in front of traffic leaves the paused
  // page live, which is exactly what a resume must never report as done.
  const serving = await currentWorkerVersionId(token, accountId, project.provider_project_name).catch(() => null);
  if (serving && serving !== versionId) {
    throw new Error("the paused page is still the live version of this site");
  }
}

/**
 * Rolls a Pages site back to the deployment that was live before the pause.
 * Cloudflare keeps the site's own deployment next to the paused page, so this
 * works from the provider's own list: a site whose deploys AfuCloud never
 * recorded still comes back. The paused page is skipped wherever it appears.
 */
async function restorePagesSiteVersion(env: Env, db: Db, project: any, token: string): Promise<void> {
  const accountId = providerAccountId(env, project);
  const projectName = project.provider_project_name;
  const pausedDeploymentId =
    typeof project.paused_pages_deployment_id === "string" ? project.paused_pages_deployment_id : "";
  const live = await listPagesDeployments(token, accountId, projectName, "production").catch(() => [] as any[]);
  let targetId = pagesDeploymentId((live ?? []).find(deployment => !isPausedPagesDeployment(deployment, pausedDeploymentId)));
  if (!targetId) {
    // Cloudflare kept nothing: fall back to the deployments AfuCloud recorded.
    const recorded = await db.getHostingDeployments(project.id, project.organization_id).catch(() => [] as any[]);
    targetId = (recorded ?? [])
      .filter((deployment: any) =>
        deployment?.environment === "production" &&
        deployment?.status === "ready" &&
        typeof deployment?.provider_deployment_id === "string" &&
        deployment.provider_deployment_id !== pausedDeploymentId)
      .map((deployment: any) => deployment.provider_deployment_id)[0] ?? "";
  }
  if (!targetId) throw new Error("this site has no earlier deployment to restore");
  await rollbackPagesDeployment(token, accountId, projectName, targetId);
  // A rollback that did not take leaves the site on the paused page, so the
  // live deployment is read back instead of being assumed.
  const after = await listPagesDeployments(token, accountId, projectName, "production").catch(() => [] as any[]);
  const current = (after ?? [])[0];
  if (current && isPausedPagesDeployment(current, pausedDeploymentId)) {
    throw new Error("the paused page is still the live deployment of this site");
  }
}

/**
 * Puts the site that was live before the pause back in front of every address.
 * The paused page is the newest deployment, so the previous ready production
 * deployment is the one to roll back to.
 */
export async function resumeHostedSite(env: Env, db: Db, project: any): Promise<boolean> {
  // Nothing to put back: a pause whose provider call never took the site down
  // left it serving, so it is already live. A site with no provider project has
  // nothing to restore either.
  if (!project?.provider_project_name) return false;
  if (!project.serving_paused_at) return true;
  try {
    if (project.provider === "vps") {
      // The site's container never stopped running, so pointing Caddy back at it
      // is the whole resume: there is no deployment to build or roll back.
      await resumeVpsSite(env, project);
    } else if (project.runtime === "worker") {
      const token = getCloudflarePlatformAccessToken(env);
      // The paused page is what the site's Worker serves now, so the version from
      // before the pause is deployed again before the addresses are checked.
      await restoreWorkerSiteVersion(env, project, token);
      await ensureWorkerPlatformHostname(
        token,
        env,
        providerAccountId(env, project),
        project.provider_project_name,
        project.platform_hostname,
      );
      // Only a site paused before the paused page replaced its Worker lost its
      // hostnames: that pause detached them, so they have to be attached again or
      // the site stays unreachable on the address people use. A site paused since
      // kept every hostname and DNS record, so there is nothing to attach back.
      if (!project.paused_worker_version_id) {
        await restoreWorkerCustomDomains(env, db, project, token);
      }
    } else {
      await restorePagesSiteVersion(env, db, project, getCloudflarePlatformAccessToken(env));
    }
    // Only a site that is actually serving again is recorded as serving again.
    await db.updateHostingProject(project.id, project.organization_id, {
      serving_paused_at: null,
      paused_worker_version_id: null,
      paused_pages_deployment_id: null,
    });
    return true;
  } catch (error) {
    // The row keeps saying the site answers with the paused page, so the next
    // attempt restores it. A resume that fails must never look like one that
    // worked: that is how an unpaused site stays paused behind a dashboard that
    // says it is active.
    console.error("[AfuCloud Hosting] resumed site did not restore", {
      projectId: project.id,
      error,
    });
    return false;
  }
}

/** Sites this worker instance already tried to restore, so a failure retries once per instance. */
const restoreAttempted = new Set<string>();

/**
 * Puts back every site that is no longer paused but still answers with the
 * paused page. A resume can fail on the provider side after the row already
 * says the site is active, and nobody should have to pause and resume a second
 * time to fix that, so opening the dashboard retries it.
 */
export async function restoreUnpausedSites(env: Env, db: Db, sites: any[]): Promise<number> {
  const stuck = (sites ?? []).filter(site =>
    site?.id && !site.paused_at && site.serving_paused_at && !restoreAttempted.has(site.id));
  if (!stuck.length) return 0;
  stuck.forEach(site => restoreAttempted.add(site.id));
  const projects = await Promise.all(
    stuck.map(site => db.getHostingProject(site.id, site.organization_id).catch(() => null)),
  );
  const results = await Promise.all(
    projects.filter(Boolean).map(project => resumeHostedSite(env, db, project)),
  );
  return results.filter(Boolean).length;
}
