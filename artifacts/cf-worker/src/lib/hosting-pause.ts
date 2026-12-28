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
 * Worker-runtime sites have no such placeholder, so their hostnames are detached
 * on pause and the platform hostname is attached again on resume.
 *
 * `serving_paused_at` records that the site was taken down, so a site paused
 * before this existed — or a pause whose provider call failed — is taken down by
 * the next enforcement instead of staying live.
 *
 * Nothing here decides *whether* a site is paused: the database row already
 * says so, and a provider call that fails only leaves the site serving until the
 * next attempt, so every call is best-effort and never fails the pause itself.
 */
import type { Env } from "../types";
import type { createDbClient } from "./db";
import { cloudflarePlatformAccountId, getCloudflarePlatformAccessToken } from "./cloudflare-account-token";
import { createDirectUploadPagesDeployment, rollbackPagesDeployment } from "./cloudflare-pages";
import { detachWorkerHostedSiteDomains, ensureWorkerPlatformHostname } from "./cloudflare-workers";
import type { PagesFile } from "./pages-upload-form";

type Db = ReturnType<typeof createDbClient>;

/** The page every address of a paused site answers with. */
export const PAUSED_SITE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>This site is paused</title>
    <style>
      :root { color-scheme: light dark; }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 24px;
        font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
        background: #f6f7f8;
        color: #111111;
      }
      main { max-width: 26rem; text-align: center; }
      h1 { margin: 0 0 8px; font-size: 1.5rem; letter-spacing: -0.02em; }
      p { margin: 0; line-height: 1.6; color: #4b5563; font-size: 0.95rem; }
      @media (prefers-color-scheme: dark) {
        body { background: #0b0c0d; color: #f4f4f5; }
        p { color: #a1a1aa; }
      }
    </style>
  </head>
  <body>
    <main>
      <h1>This site is paused</h1>
      <p>The owner paused this site on AfuCloud. It starts serving again as soon as it is resumed from the dashboard.</p>
    </main>
  </body>
</html>
`;

export function pausedSiteFiles(): PagesFile[] {
  return [{ path: "index.html", content: new TextEncoder().encode(PAUSED_SITE_HTML) }];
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
  const token = getCloudflarePlatformAccessToken(env);
  try {
    if (project.runtime === "worker") {
      await detachWorkerHostedSiteDomains(
        token,
        env,
        providerAccountId(env, project),
        project.provider_project_name,
      );
    } else {
      await createDirectUploadPagesDeployment(
        token,
        providerAccountId(env, project),
        project.provider_project_name,
        { branch: project.production_branch || "main", files: pausedSiteFiles() },
      );
    }
    await db.updateHostingProject(project.id, project.organization_id, {
      serving_paused_at: new Date().toISOString(),
    });
  } catch (error) {
    console.error("[AfuCloud Hosting] paused site is still serving", {
      projectId: project.id,
      error,
    });
  }
}

/**
 * Puts the site that was live before the pause back in front of every address.
 * The paused page is the newest deployment, so the previous ready production
 * deployment is the one to roll back to.
 */
export async function resumeHostedSite(env: Env, db: Db, project: any): Promise<void> {
  if (!project?.provider_project_name || !project.serving_paused_at) return;
  const token = getCloudflarePlatformAccessToken(env);
  try {
    if (project.runtime === "worker") {
      await ensureWorkerPlatformHostname(
        token,
        env,
        providerAccountId(env, project),
        project.provider_project_name,
      );
    } else {
      const deployments = await db.getHostingDeployments(project.id, project.organization_id).catch(() => [] as any[]);
      const previous = (deployments ?? []).find((deployment: any) =>
        deployment.environment === "production" &&
        deployment.status === "ready" &&
        deployment.provider_deployment_id,
      );
      if (previous) {
        await rollbackPagesDeployment(
          token,
          providerAccountId(env, project),
          project.provider_project_name,
          previous.provider_deployment_id,
        );
      }
    }
    await db.updateHostingProject(project.id, project.organization_id, { serving_paused_at: null });
  } catch (error) {
    console.error("[AfuCloud Hosting] resumed site did not restore", {
      projectId: project.id,
      error,
    });
  }
}
