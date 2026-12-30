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
 * The page says why the site stopped: a site a person paused keeps the owner
 * copy, and a site AfuCloud paused for billing says the hosting fees that keep
 * it online are unpaid, then tells the visitor to contact the developer and the
 * developer to renew or upgrade the plan. A billing pause also emails the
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
import { createDirectUploadPagesDeployment, rollbackPagesDeployment } from "./cloudflare-pages";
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
import type { PagesFile } from "./pages-upload-form";

type Db = ReturnType<typeof createDbClient>;

const DASHBOARD_URL = "https://cloud.afuchat.com";

/** Reasons AfuCloud itself applied, so the account is told and the page explains. */
const BILLING_PAUSE_REASONS = new Set(["plan_expired", "plan_limit", "usage_limit"]);

type PauseCopy = {
  /** The first line under the heading. */
  body: string;
  /** Names the plan problem behind a billing pause. */
  detail?: string;
  /** What happens next, for a pause a person made by hand. */
  next?: string;
};

/**
 * What the paused page says, by the reason stored on the row. Only `manual`
 * blames the owner; a billing pause is about the hosting fees that keep the site
 * online, so the page says that and leaves the plan details as a second line.
 */
const PAUSE_COPY: Record<string, PauseCopy> = {
  manual: {
    body: "The owner paused this site on AfuCloud.",
    next: "It starts serving again as soon as it is resumed from the dashboard.",
  },
  plan_expired: {
    body: "AfuCloud paused this site because the hosting fees that keep it online are not paid on its account.",
    detail: "The hosting plan that paid for this site ended and was not renewed.",
  },
  plan_limit: {
    body: "AfuCloud paused this site because the hosting fees that keep it online are not paid on its account.",
    detail: "The plan on the account does not cover every site it hosts, so this one waits until the plan is upgraded.",
  },
  usage_limit: {
    body: "AfuCloud paused this site because the hosting fees that keep it online are not paid on its account.",
    detail: "The account is using more storage than its hosting plan pays for.",
  },
};

/** A pause recorded before reasons existed says nothing about who paused it. */
const UNKNOWN_PAUSE_COPY: PauseCopy = {
  body: "This site is paused on AfuCloud.",
  next: "It serves again as soon as it is resumed from the AfuCloud dashboard.",
};

/**
 * The products and company pages shown in the footer, mirroring the dashboard's
 * own footer (see `CompanyFooter`) so the paused page points at the same real
 * destinations.
 */
const FOOTER_GROUPS: Array<{ title: string; links: Array<{ label: string; href: string }> }> = [
  {
    title: "AfuCloud",
    links: [
      { label: "Overview", href: `${DASHBOARD_URL}/` },
      { label: "Documentation", href: `${DASHBOARD_URL}/docs` },
      { label: "Roadmap", href: `${DASHBOARD_URL}/roadmap` },
    ],
  },
  {
    title: "Ecosystem",
    links: [
      { label: "AfuChat", href: "https://www.afuchat.com/" },
      { label: "Engagera AI", href: "https://engagera.afuchat.com/" },
      { label: "AfuMail", href: "https://email.afuchat.com/" },
      { label: "AfuChat Movies", href: "https://movies.afuchat.com/" },
      { label: "AfuChat Ads", href: "https://ads.afuchat.com/" },
    ],
  },
  {
    title: "Company",
    links: [
      { label: "AfuChat Technologies Limited", href: "https://www.afuchat.com/" },
      { label: "All products", href: "https://www.afuchat.com/products" },
      { label: "Contact", href: "https://www.afuchat.com/contact" },
    ],
  },
  {
    title: "Legal",
    links: [
      { label: "Privacy policy", href: "https://www.afuchat.com/legal/privacy" },
      { label: "Terms of service", href: "https://www.afuchat.com/legal/terms" },
      { label: "Cookie policy", href: "https://www.afuchat.com/legal/cookies" },
    ],
  },
];

function footerGroupHtml(group: { title: string; links: Array<{ label: string; href: string }> }) {
  const links = group.links
    .map(link => `<li><a href="${link.href}">${link.label}</a></li>`)
    .join("");
  return `<nav aria-label="${group.title}"><h2>${group.title}</h2><ul>${links}</ul></nav>`;
}

/**
 * Who does what while the hosting fees are unpaid: a visitor or client cannot
 * fix it, and the person who can is the one holding the AfuCloud account.
 */
const BILLING_NEXT_STEPS = `<div class="who">
        <p class="who-title">What happens next</p>
        <ul>
          <li><strong>If you are the client or customer:</strong> contact the developer or team who built and manages this site. They hold its AfuCloud hosting account and can bring it back online.</li>
          <li><strong>If you are the developer:</strong> open AfuCloud Hosting and renew or upgrade to a paid hosting plan. The site serves again as soon as the plan is active.</li>
        </ul>
      </div>`;

/** The page every address of a paused site answers with. */
export function pausedSiteHtml(reason?: string | null): string {
  const key = typeof reason === "string" ? reason : "";
  const copy = PAUSE_COPY[key] ?? UNKNOWN_PAUSE_COPY;
  const year = new Date().getFullYear();
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>This site is paused</title>
    <style>
      :root { color-scheme: light dark; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        flex-direction: column;
        font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
        background: #f6f7f8;
        color: #111111;
      }
      main {
        flex: 1;
        display: grid;
        place-items: center;
        align-content: center;
        padding: 56px 24px;
        text-align: center;
      }
      .brand { margin: 0 0 14px; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.09em; text-transform: uppercase; color: #07965b; }
      h1 { margin: 0 0 12px; font-size: 1.5rem; letter-spacing: -0.02em; }
      .body, .next { margin: 0 auto; max-width: 26rem; line-height: 1.6; color: #4b5563; font-size: 0.95rem; }
      .next { margin-top: 10px; }
      .detail { margin: 8px auto 0; max-width: 26rem; line-height: 1.6; color: #6b7280; font-size: 0.88rem; }
      .cta { margin: 22px 0 0; }
      .cta a { display: inline-block; padding: 11px 18px; border-radius: 8px; background: #07965b; color: #ffffff; font-size: 0.9rem; font-weight: 600; text-decoration: none; }
      .who { margin: 26px auto 0; max-width: 26rem; padding: 16px 18px; border: 1px solid #e5ebe7; border-radius: 10px; background: #ffffff; text-align: left; }
      .who-title { margin: 0 0 10px; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #111111; }
      .who ul { margin: 0; padding: 0; list-style: none; }
      .who li { margin: 0 0 10px; font-size: 0.85rem; line-height: 1.6; color: #4b5563; }
      .who li:last-child { margin-bottom: 0; }
      .who strong { color: #111111; font-weight: 600; }
      footer { border-top: 1px solid #e5ebe7; background: #ffffff; padding: 32px 24px 24px; }
      .footer-inner { max-width: 64rem; margin: 0 auto; }
      .footer-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(7.5rem, 1fr)); gap: 24px 20px; }
      .footer-brand { grid-column: 1 / -1; }
      .footer-name { margin: 0; font-size: 0.95rem; font-weight: 700; color: #07965b; }
      .footer-tagline { margin: 8px 0 0; max-width: 18rem; font-size: 0.8rem; line-height: 1.6; color: #6b7280; }
      footer h2 { margin: 0 0 10px; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #111111; }
      footer ul { margin: 0; padding: 0; list-style: none; }
      footer li { margin-bottom: 8px; }
      footer a { color: #6b7280; font-size: 0.82rem; line-height: 1.5; text-decoration: none; }
      footer a:hover, footer a:focus { color: #07965b; text-decoration: underline; }
      .footer-legal { max-width: 64rem; margin: 28px auto 0; padding-top: 16px; border-top: 1px solid #edf1ee; font-size: 0.72rem; line-height: 1.6; color: #89938d; }
      @media (min-width: 48rem) {
        .footer-brand { grid-column: auto; }
      }
      @media (prefers-color-scheme: dark) {
        body { background: #0b0c0d; color: #f4f4f5; }
        .body, .next { color: #a1a1aa; }
        .detail { color: #8b8b93; }
        .who { background: #141615; border-color: #1f2421; }
        .who-title, .who strong { color: #f4f4f5; }
        .who li { color: #a1a1aa; }
        footer { background: #101112; border-top-color: #1f2421; }
        footer h2 { color: #f4f4f5; }
        footer a { color: #9ca3af; }
        .footer-legal { border-top-color: #1f2421; }
      }
    </style>
  </head>
  <body>
    <main>
      <p class="brand">AfuCloud Hosting</p>
      <h1>This site is paused</h1>
      <p class="body">${copy.body}</p>
      ${copy.detail ? `<p class="detail">${copy.detail}</p>` : ""}
      ${copy.next ? `<p class="next">${copy.next}</p>` : ""}
      <p class="cta"><a href="${DASHBOARD_URL}/hosting">Open AfuCloud Hosting</a></p>
      ${BILLING_PAUSE_REASONS.has(key) ? BILLING_NEXT_STEPS : ""}
    </main>
    <footer>
      <div class="footer-inner">
        <div class="footer-grid">
          <div class="footer-brand">
            <p class="footer-name">AfuCloud</p>
            <p class="footer-tagline">Website hosting, media storage and CDN delivery from AfuChat Technologies Limited.</p>
          </div>
          ${FOOTER_GROUPS.map(footerGroupHtml).join("\n          ")}
        </div>
        <p class="footer-legal">© ${year} AfuChat Technologies Limited. All rights reserved. Built in Uganda.</p>
      </div>
    </footer>
  </body>
</html>
`;
}

/** The page for a pause whose reason is not recorded. */
export const PAUSED_SITE_HTML = pausedSiteHtml(null);

export function pausedSiteFiles(reason?: string | null): PagesFile[] {
  return [{ path: "index.html", content: new TextEncoder().encode(pausedSiteHtml(reason)) }];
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
  let pausedVersionId: string | null = null;
  try {
    if (project.runtime === "worker") {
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
        pausedSiteHtml(project.pause_reason),
      );
    } else {
      await createDirectUploadPagesDeployment(
        token,
        providerAccountId(env, project),
        project.provider_project_name,
        { branch: project.production_branch || "main", files: pausedSiteFiles(project.pause_reason) },
      );
    }
    await db.updateHostingProject(project.id, project.organization_id, {
      serving_paused_at: new Date().toISOString(),
      ...(pausedVersionId ? { paused_worker_version_id: pausedVersionId } : {}),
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
    await db.updateHostingProject(project.id, project.organization_id, {
      serving_paused_at: null,
      paused_worker_version_id: null,
    });
  } catch (error) {
    console.error("[AfuCloud Hosting] resumed site did not restore", {
      projectId: project.id,
      error,
    });
  }
}
