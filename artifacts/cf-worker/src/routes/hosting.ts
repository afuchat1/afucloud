import { Hono } from "hono";
import type { AuthVariables, DbClient, Env } from "../types";
import { createDbClient } from "../lib/db";
import { hasOrganizationPermission, requireAccountAuth, requireAuth } from "../middleware/auth";
import { cloudflarePlatformAccountId, getCloudflarePlatformAccessToken } from "../lib/cloudflare-account-token";
import {
  clearStaleSiteRecords,
  detachHostedSiteDomains,
  ensurePlatformHostingTarget,
  forwardApexToWww,
  hostingCnameDomain,
  hostingDnsRecord,
  isApexHostname,
  pointHostingDomainAtSite,
  removeApexWwwRedirect,
  resolvePlatformAddresses,
  type HostingDnsRecord,
} from "../lib/hosting-dns";
import { requestError } from "../lib/hosting-errors";
import { pauseHostedSite, resumeHostedSite, restoreUnpausedSites } from "../lib/hosting-pause";
import {
  addPagesDomain,
  createPagesDeployment,
  createPagesProject,
  deletePagesDomain,
  deletePagesProject,
  getPagesDeploymentLogs,
  listPagesDomains,
  rollbackPagesDeployment,
  SKIP_DEPENDENCY_INSTALL,
  updatePagesProject,
  type PagesDeployment,
  type PagesDomain,
  type PagesLog,
  type PagesProject,
} from "../lib/cloudflare-pages";
import {
  activeProjects,
  createGitHubInstallationToken,
  decryptHostingSecret,
  encryptHostingSecret,
  getGitHubInstallationDetails,
  getGitHubRepositoryBranch,
  getGitHubUser,
  hashText,
  isSafeRelativePath,
  listGitHubInstallationRepositories,
  listGitHubRepositoryBranches,
  listGitHubUserInstallations,
  randomUrlSafeToken,
  redactSecretValues,
  resumeBlocker,
  siteAddressName,
  userCanAccessGitHubInstallation,
  verifyGitHubWebhookSignature,
  type GitHubRepository,
} from "@workspace/hosting-core";
import { CloudflareRequestError } from "@workspace/cloudflare-integration";
import {
  attachWorkerDomain,
  deleteWorkerScript,
  detachWorkerHostedSiteDomains,
  detachWorkerHostname,
  ensureWorkerPlatformHostname,
  listWorkerDomains,
} from "../lib/cloudflare-workers";
import { frameworkCommands, resolveBuildPlan } from "../lib/framework-detect";
import {
  finalizeRunnerDeployment,
  processHostingDeploymentById,
  synchronizeProviderDeployment,
} from "../lib/hosting-jobs";
import {
  assertBuildAllowance,
  assertHostingDomainAllowance,
  assertHostingSiteAllowance,
  enforceHostingSitePauses,
  ensureHostingSiteAddresses,
  HostingLimitError,
  hostingSiteAccess,
} from "../lib/hosting-access";
import { buildRunnerToken, buildRunnerUrl, runnerTarget } from "../lib/build-dispatch";
import { MoveRejected, planProviderMove } from "../lib/hosting-move";

type WorkerContext = { Bindings: Env; Variables: AuthVariables };
type Framework = "auto" | "static" | "vite" | "react" | "vue" | "angular" | "nextjs" | "tanstack-start";
type Runtime = "static" | "worker" | "node" | "python";
type DeploymentEnvironment = "production" | "preview";

const hosting = new Hono<WorkerContext>();
const frameworkValues = new Set<Framework>([
  "auto",
  "static",
  "vite",
  "react",
  "vue",
  "angular",
  "nextjs",
  "tanstack-start",
]);
const runtimeValues = new Set<Runtime>(["static", "worker", "node", "python"]);
const GITHUB_WEBHOOK_MAX_BYTES = 1_000_000;

function asRecord(value: unknown): Record<string, any> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, any>
    : null;
}

function publicHostingProject(project: any) {
  if (!project) return null;
  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    repositoryId: project.github_repository_id,
    repositoryFullName: project.repository_full_name,
    repositoryPrivate: project.repository_private,
    githubInstallationId: project.github_installation_id,
    productionBranch: project.production_branch,
    rootDirectory: project.root_directory,
    framework: project.framework,
    runtime: project.runtime,
    provider: project.provider,
    providerAccountId: project.provider_account_id,
    providerProjectName: project.provider_project_name,
    platformHostname: project.platform_hostname ?? null,
    installCommand: project.install_command,
    buildCommand: project.build_command,
    outputDirectory: project.output_directory,
    runCommand: project.run_command,
    previewDeploymentsEnabled: project.preview_deployments_enabled,
    pausedAt: project.paused_at ?? null,
    pauseReason: project.pause_reason ?? null,
    createdAt: project.created_at,
    updatedAt: project.updated_at,
  };
}

function publicDeployment(deployment: any) {
  return {
    id: deployment.id,
    projectId: deployment.project_id,
    sourceDeploymentId: deployment.source_deployment_id,
    environment: deployment.environment,
    trigger: deployment.trigger,
    branch: deployment.branch,
    commitSha: deployment.commit_sha,
    commitMessage: deployment.commit_message,
    pullRequestNumber: deployment.pull_request_number,
    status: deployment.status,
    provider: deployment.provider,
    deploymentUrl: deployment.deployment_url,
    previewUrl: deployment.preview_url,
    errorCode: deployment.error_code,
    errorMessage: deployment.error_message,
    attempts: deployment.attempts,
    startedAt: deployment.started_at,
    completedAt: deployment.completed_at,
    createdAt: deployment.created_at,
  };
}

function publicDomain(domain: any, dns: { apex: boolean; record: HostingDnsRecord }) {
  return {
    id: domain.id,
    projectId: domain.project_id,
    hostname: domain.hostname,
    verificationStatus: domain.verification_status,
    sslStatus: domain.ssl_status,
    providerDomainId: domain.provider_domain_id,
    // A root domain needs an A record and a subdomain a CNAME, so the record is
    // decided per hostname instead of assuming a CNAME for everything.
    apex: dns.apex,
    dnsRecord: {
      type: dns.record.type,
      name: domain.hostname,
      value: dns.record.values[0],
      values: dns.record.values,
    },
    createdAt: domain.created_at,
    updatedAt: domain.updated_at,
  };
}

/** The DNS record a hostname needs, so the dashboard never asks for an invalid one. */
async function dnsForHostname(
  hostname: string,
  target: string,
  addresses: string[],
): Promise<{ apex: boolean; record: HostingDnsRecord }> {
  const apex = await isApexHostname(hostname);
  return { apex, record: hostingDnsRecord(apex, target, addresses) };
}

/**
 * Attaches `www.<root>` to the same site, best effort. The name already
 * belonging to another site must never fail the root domain add.
 */
async function attachWwwHostname(
  db: DbClient,
  token: string,
  project: any,
  organizationId: string,
  userId: string,
  rootHostname: string,
  target: string,
  addresses: string[],
) {
  const hostname = `www.${rootHostname}`;
  try {
    const existing = (await db.getHostingDomains(project.id, organizationId))
      .find(item => item.hostname === hostname);
    if (existing) return existing;
    const providerDomain = await addPagesDomain(
      token,
      project.provider_account_id,
      project.provider_project_name,
      hostname,
    );
    const state = mapPagesDomain(providerDomain);
    const created = await db.createHostingDomain({
      user_id: userId,
      organization_id: organizationId,
      project_id: project.id,
      hostname,
      verification_token: null,
      verification_status: state.verificationStatus,
      ssl_status: state.sslStatus,
      provider_domain_id: providerDomain.id ?? hostname,
    });
    if (!created) return null;
    await pointHostingDomainAtSite(token, hostname, target, { apex: false, addresses });
    return created;
  } catch {
    return null;
  }
}

function githubConfigured(env: Env): boolean {
  return Boolean(
    env.GITHUB_APP_ID &&
    env.GITHUB_APP_SLUG &&
    env.GITHUB_APP_PRIVATE_KEY &&
    env.GITHUB_APP_CLIENT_ID &&
    env.GITHUB_APP_CLIENT_SECRET &&
    env.GITHUB_APP_AUTH_CALLBACK_URL &&
    env.HOSTING_ENCRYPTION_KEY,
  );
}

function requireGitHubConfiguration(env: Env): {
  appId: string;
  privateKey: string;
  appSlug: string;
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
} {
  if (
    !env.GITHUB_APP_ID ||
    !env.GITHUB_APP_PRIVATE_KEY ||
    !env.GITHUB_APP_SLUG ||
    !env.GITHUB_APP_CLIENT_ID ||
    !env.GITHUB_APP_CLIENT_SECRET ||
    !env.GITHUB_APP_AUTH_CALLBACK_URL ||
    !env.HOSTING_ENCRYPTION_KEY
  ) {
    throw new Error("GitHub App hosting is not configured on the AfuCloud API Worker.");
  }
  const callback = new URL(env.GITHUB_APP_AUTH_CALLBACK_URL);
  if (callback.protocol !== "https:") {
    throw new Error("GitHub App authorization callback must use HTTPS.");
  }
  return {
    appId: env.GITHUB_APP_ID,
    privateKey: env.GITHUB_APP_PRIVATE_KEY,
    appSlug: env.GITHUB_APP_SLUG,
    clientId: env.GITHUB_APP_CLIENT_ID,
    clientSecret: env.GITHUB_APP_CLIENT_SECRET,
    callbackUrl: callback.toString(),
  };
}

async function rateLimit(
  db: DbClient,
  bucket: string,
  limit: number,
): Promise<boolean> {
  return db.consumeHostingRateLimit(bucket, limit);
}

async function ownedProject(db: DbClient, projectId: string, organizationId: string) {
  return db.getHostingProject(projectId, organizationId);
}

/**
 * A paused site refuses to publish, exactly like a paused API project refusing
 * its API keys. The site keeps its history and domains, so resuming restores it.
 */
function pausedSite(project: any) {
  return {
    error: "This site is paused because your plan no longer covers it. Resume it to deploy.",
    paused: true,
    pauseReason: project.pause_reason ?? null,
    upgradeRequired: true,
  };
}

/**
 * Hosting changes need the organization's permission for that part of hosting;
 * members can always read. `hasOrganizationPermission` holds owners exempt.
 */
const manageDenied = { error: "Your organization has not given you permission to change this hosting setting." };

async function installationToken(
  db: DbClient,
  organizationId: string,
  installationRowId: string,
  env: Env,
): Promise<string> {
  const installation = await db.getGithubInstallation(installationRowId, organizationId);
  if (!installation) throw new Error("GitHub installation not found. Reconnect GitHub and retry.");
  const config = requireGitHubConfiguration(env);
  return createGitHubInstallationToken(
    config.appId,
    config.privateKey,
    installation.installation_id,
  ).then(result => result.token);
}

function normalizeFramework(value: unknown): Framework {
  return typeof value === "string" && frameworkValues.has(value as Framework)
    ? value as Framework
    : "auto";
}

function validCommitSha(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{40,64}$/i.test(value);
}

function safeText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= maxLength ? normalized : null;
}

/**
 * The readable AfuCloud address a new site is published on, e.g.
 * preview-honeybee.afuchat.com. Two accounts may pick the same site name, so an
 * address already in use is numbered instead of reused.
 */
async function allocatePlatformHostname(db: DbClient, name: string, domain: string): Promise<string> {
  const taken = new Set(await db.listHostingPlatformHostnames().catch(() => [] as string[]));
  const base = siteAddressName(name);
  for (let suffix = 1; suffix < 100; suffix += 1) {
    const hostname = `${base}${suffix === 1 ? "" : `-${suffix}`}.${domain}`;
    if (!taken.has(hostname)) return hostname;
  }
  throw new Error("AfuCloud could not find a free address for this site name. Try a different name.");
}

function projectSlug(name: string, organizationId: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "site";
  const random = randomUrlSafeToken(8).toLowerCase().replace(/[_-]/g, "a").slice(0, 10);
  return `afu-${base}-${organizationId.replace(/-/g, "").slice(0, 6)}-${random}`.slice(0, 63);
}

function validateHostname(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hostname = value.trim().toLowerCase().replace(/\.$/, "");
  if (
    hostname.length > 253 ||
    !hostname.includes(".") ||
    /^[0-9.]+$/.test(hostname) ||
    hostname.split(".").some(label =>
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
    )
  ) return null;
  return hostname;
}

/**
 * A site with no install or build step is published by direct upload instead of
 * a provider Git build, so it works for any customer repository.
 */
function projectNeedsBuild(project: any): boolean {
  return [project.install_command, project.build_command]
    .some(value => typeof value === "string" && Boolean(value.trim()));
}

function pagesBuildConfig(project: any): Record<string, unknown> {
  const commands = [project.install_command, project.build_command]
    .filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
  const config: Record<string, unknown> = { root_dir: project.root_directory || "." };
  if (commands.length) config.build_command = commands.join(" && ");
  if (project.output_directory) config.destination_dir = project.output_directory;
  return config;
}

function pagesSourceConfig(project: any): Record<string, unknown> {
  return {
    production_branch: project.production_branch,
    production_deployments_enabled: false,
    preview_deployment_setting: "none",
  };
}

/**
 * The CNAME target customers see for a site. It is the platform-owned hostname
 * whenever that can be attached, so the provider is never published in DNS.
 */
async function hostingTargetForProject(
  db: DbClient,
  env: Env,
  organizationId: string,
  project: any,
): Promise<string> {
  const providerTarget = `${project.provider_project_name}.pages.dev`;
  try {
    const token = cloudflareTokenForProject(env);
    return await ensurePlatformHostingTarget(
      token,
      env,
      project.provider_account_id,
      project.provider_project_name,
      project.platform_hostname,
    );
  } catch {
    return providerTarget;
  }
}

/**
 * Every site is published into AfuCloud's own provider account, so all project
 * calls use the platform token and no customer account is involved.
 */
function cloudflareTokenForProject(env: Env): string {
  return getCloudflarePlatformAccessToken(env);
}

async function createDeploymentRow(
  db: DbClient,
  project: any,
  input: {
    environment: DeploymentEnvironment;
    trigger: "manual" | "push" | "pull_request" | "redeploy" | "rollback";
    branch: string;
    commitSha: string;
    commitMessage?: string | null;
    pullRequestNumber?: number | null;
    sourceDeploymentId?: string | null;
    sourceDeliveryId?: string | null;
  },
) {
  if (input.sourceDeliveryId) {
    const existing = await db.getHostingDeploymentBySourceDelivery(project.id, input.sourceDeliveryId);
    if (existing) return existing;
  }
  return db.createHostingDeployment({
    user_id: project.user_id,
    organization_id: project.organization_id,
    project_id: project.id,
    source_deployment_id: input.sourceDeploymentId ?? null,
    source_delivery_id: input.sourceDeliveryId ?? null,
    environment: input.environment,
    trigger: input.trigger,
    branch: input.branch,
    commit_sha: input.commitSha,
    commit_message: input.commitMessage ?? null,
    pull_request_number: input.pullRequestNumber ?? null,
    status: "queued",
    provider: project.provider,
  });
}

function scheduleDeployment(c: any, env: Env, db: DbClient, deployment: any) {
  if (!deployment?.id) return;
  c.executionCtx.waitUntil(processHostingDeploymentById(env, db, deployment.id));
}

/**
 * Deploys a site that was just moved to AfuCloud's own server. The site keeps
 * serving from where it was until the new container answers, so a failed move
 * deployment is visible and retryable rather than a site that stopped.
 */
async function queueServerDeployment(c: any, db: DbClient, project: any) {
  try {
    const token = await installationToken(db, project.organization_id, project.github_installation_id, c.env);
    const branch = await getGitHubRepositoryBranch(token, project.repository_full_name, project.production_branch);
    const deployment = await createDeploymentRow(db, project, {
      environment: "production",
      trigger: "manual",
      branch: branch.name,
      commitSha: branch.commitSha,
      commitMessage: "Moved to AfuCloud's own server",
    });
    if (deployment) scheduleDeployment(c, c.env, db, deployment);
  } catch {
    // The project already points at its new host; the dashboard can deploy it.
  }
}

function mapPagesDomain(domain: PagesDomain) {
  const providerState = `${domain.status ?? ""} ${domain.verification_data?.status ?? ""}`.toLowerCase();
  const sslState = (domain.ssl?.status ?? "").toLowerCase();
  return {
    verificationStatus: ["active", "verified", "success"].some(value => providerState.includes(value))
      ? "verified"
      : providerState.includes("fail") || providerState.includes("error")
        ? "failed"
        : "pending",
    sslStatus: ["active", "issued", "success"].some(value => sslState.includes(value))
      ? "active"
      : sslState.includes("fail") || sslState.includes("error")
        ? "failed"
        : "pending",
  };
}

/**
 * Attaches a customer hostname to whichever provider the project deploys to: a
 * Pages project for a static site, a Worker for a server-rendered one.
 */
/** The provider's refusal to attach a hostname whose DNS record it does not own. */
function isExternallyManagedDnsError(error: unknown): boolean {
  return (
    error instanceof CloudflareRequestError && /externally managed DNS records/i.test(error.message)
  );
}

async function attachProjectDomain(
  env: Env,
  accessToken: string,
  project: any,
  hostname: string,
): Promise<{ providerDomainId: string; state: { verificationStatus: string; sslStatus: string } }> {
  const attach = async () => {
    if (project.runtime === "worker") {
      const domain = await attachWorkerDomain(accessToken, project.provider_account_id, {
        hostname,
        service: project.provider_project_name,
        zoneName: hostingCnameDomain(env),
      });
      // Cloudflare issues a Worker custom domain's certificate itself, so an
      // accepted hostname is already serving.
      return {
        providerDomainId: domain.id ?? hostname,
        state: { verificationStatus: "verified", sslStatus: "active" },
      };
    }
    const domain = await addPagesDomain(
      accessToken,
      project.provider_account_id,
      project.provider_project_name,
      hostname,
    );
    return { providerDomainId: domain.id ?? hostname, state: mapPagesDomain(domain) };
  };
  try {
    return await attach();
  } catch (error) {
    // A hostname still carrying the DNS record of the site it was attached to
    // before is refused. That leftover record is cleared and the attach retried
    // once, so moving a domain between sites needs no manual DNS work; a record
    // aimed anywhere else is left alone and reported to the customer.
    if (!isExternallyManagedDnsError(error)) throw error;
    if (!(await clearStaleSiteRecords(accessToken, hostname))) throw error;
    return attach();
  }
}

/** The hostnames a project's provider currently serves. */
async function projectProviderDomains(accessToken: string, project: any): Promise<PagesDomain[]> {
  if (project.runtime === "worker") {
    const domains = await listWorkerDomains(
      accessToken,
      project.provider_account_id,
      project.provider_project_name,
    );
    return domains.map(domain => ({
      id: domain.id,
      name: domain.hostname,
      status: "active",
      ssl: { status: "active" },
    }));
  }
  return listPagesDomains(accessToken, project.provider_account_id, project.provider_project_name);
}

async function detachProjectDomain(accessToken: string, project: any, hostname: string): Promise<void> {
  if (project.runtime === "worker") {
    await detachWorkerHostname(
      accessToken,
      project.provider_account_id,
      project.provider_project_name,
      hostname,
    );
    return;
  }
  await deletePagesDomain(accessToken, project.provider_account_id, project.provider_project_name, hostname);
}

/**
 * The CNAME target customers point their DNS at for this project. A Worker site
 * needs its platform hostname attached to the Worker first.
 */
async function projectPlatformTarget(env: Env, accessToken: string, project: any): Promise<string> {
  if (project.runtime !== "worker") {
    return ensurePlatformHostingTarget(
      accessToken,
      env,
      project.provider_account_id,
      project.provider_project_name,
      project.platform_hostname,
    );
  }
  const target = await ensureWorkerPlatformHostname(
    accessToken,
    env,
    project.provider_account_id,
    project.provider_project_name,
    project.platform_hostname,
  );
  if (!target) {
    throw new Error("AfuCloud could not attach this site's platform hostname to its Worker. Try again shortly.");
  }
  return target;
}

async function configurePagesEnvironment(
  db: DbClient,
  env: Env,
  project: any,
  token: string,
  changes?: { environment: DeploymentEnvironment; name: string; value?: string; remove?: boolean },
) {
  if (!env.HOSTING_ENCRYPTION_KEY) {
    throw new Error("Hosting secret encryption is not configured on the AfuCloud API Worker.");
  }
  const stored = await db.getHostingEnvironmentVariables(project.id, project.organization_id);
  const values: Record<
    DeploymentEnvironment,
    Record<string, { type: "secret_text" | "plain_text"; value: string }>
  > = {
    production: {},
    preview: {},
  };
  for (const variable of stored) {
    const environment = variable.environment as DeploymentEnvironment;
    if (environment !== "production" && environment !== "preview") continue;
    values[environment][variable.name] = {
      type: "secret_text",
      value: await decryptHostingSecret(variable.encrypted_value, env.HOSTING_ENCRYPTION_KEY),
    };
  }
  // Kept with every sync: AfuCloud installs in build_command, so Cloudflare's
  // frozen-lockfile automatic install must stay off or stale lockfiles break builds.
  if (typeof project.install_command === "string" && project.install_command.trim()) {
    values.production[SKIP_DEPENDENCY_INSTALL] = { type: "plain_text", value: "1" };
  }
  if (changes) {
    if (changes.remove) delete values[changes.environment][changes.name];
    else if (changes.value !== undefined) {
      values[changes.environment][changes.name] = { type: "secret_text", value: changes.value };
    }
  }
  await updatePagesProject(token, project.provider_account_id, project.provider_project_name, {
    deployment_configs: {
      production: { env_vars: values.production },
      preview: { env_vars: values.preview },
    },
  });
}

function asGitHubRepository(value: GitHubRepository) {
  return {
    id: String(value.id),
    fullName: value.full_name,
    name: value.name,
    private: value.private,
    defaultBranch: value.default_branch,
    pushedAt: value.pushed_at ?? null,
    owner: { login: value.owner.login, id: value.owner.id == null ? null : String(value.owner.id) },
  };
}

// GitHub App installation flow uses a one-time, database-backed callback state.
hosting.post("/github/install", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.github")) return c.json(manageDenied, 403);
  if (!await rateLimit(db, `hosting:github-install:${c.get("userId")}`, 10)) {
    return c.json({ error: "Too many GitHub connection attempts. Try again in a minute." }, 429);
  }
  try {
    const config = requireGitHubConfiguration(c.env);
    const state = randomUrlSafeToken(32);
    await db.createHostingOAuthState({
      state_hash: await hashText(state),
      user_id: c.get("userId"),
      organization_id: organizationId,
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    const installUrl = new URL("https://github.com/login/oauth/authorize");
    installUrl.searchParams.set("client_id", config.clientId);
    installUrl.searchParams.set("redirect_uri", config.callbackUrl);
    installUrl.searchParams.set("scope", "read:user");
    installUrl.searchParams.set("state", state);
    return c.json({ authorizationUrl: installUrl.toString() });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "GitHub App could not be configured." }, 503);
  }
});

hosting.get("/github/oauth/callback", async c => {
  const state = c.req.query("state") ?? "";
  const code = c.req.query("code") ?? "";
  const oauthError = c.req.query("error");
  const destination = new URL("/hosting", c.env.PUBLIC_SITE_URL ?? "https://cloud.afuchat.com");
  if (!state || oauthError || !code) {
    destination.searchParams.set("github", oauthError ? "denied" : "failed");
    return c.redirect(destination.toString(), 302);
  }

  const db = createDbClient(c.env);
  const stateHash = await hashText(state);
  try {
    const stateRow = await db.consumeHostingOAuthState(stateHash);
    if (!stateRow) {
      destination.searchParams.set("github", "expired");
      return c.redirect(destination.toString(), 302);
    }
    const config = requireGitHubConfiguration(c.env);
    const exchangeBody = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      redirect_uri: config.callbackUrl,
    });
    const response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: exchangeBody,
      signal: AbortSignal.timeout(12_000),
    });
    const tokenResult = await response.json().catch(() => ({})) as {
      access_token?: string;
      error?: string;
    };
    if (!response.ok || !tokenResult.access_token) {
      throw new Error("GitHub user authorization failed.");
    }
    const githubUser = await getGitHubUser(tokenResult.access_token);
    const installState = randomUrlSafeToken(32);
    await db.createHostingOAuthState({
      state_hash: await hashText(installState),
      user_id: stateRow.user_id,
      organization_id: stateRow.organization_id,
      github_user_id: String(githubUser.id),
      github_login: githubUser.login,
      github_access_token_encrypted: await encryptHostingSecret(
        tokenResult.access_token,
        c.env.HOSTING_ENCRYPTION_KEY!,
      ),
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });

    // GitHub shows the installation settings page to an account that already
    // installed the app, and that page never calls the setup callback. Link the
    // existing installation here so the user lands back on the dashboard.
    const userInstallations = await listGitHubUserInstallations(tokenResult.access_token);
    const linkedInstallationIds: string[] = [];
    for (const item of userInstallations) {
      const installationId = String(item.id);
      // Scoped to this organization: an installation another organization has
      // already linked gets its own row here instead of being refused.
      const existing = await db.getGithubInstallationByInstallationId(installationId, stateRow.organization_id);
      if (existing) {
        if (!existing.active) {
          await db.updateGithubInstallation(existing.id, { active: true, updated_at: new Date().toISOString() });
        }
        linkedInstallationIds.push(installationId);
        continue;
      }
      await db.createGithubInstallation({
        user_id: stateRow.user_id,
        organization_id: stateRow.organization_id,
        installation_id: installationId,
        account_login: item.account.login,
        account_type: item.account.type,
        active: true,
      });
      await db.logActivity({
        user_id: stateRow.user_id,
        action: "connect",
        resource: "hosting_github",
        resource_id: installationId,
        metadata: { accountLogin: item.account.login },
      });
      linkedInstallationIds.push(installationId);
    }
    if (linkedInstallationIds.length > 0) {
      await db.clearHostingOAuthStateToken(await hashText(installState));
      destination.searchParams.set("github", "connected");
      return c.redirect(destination.toString(), 302);
    }
    const installationUrl = new URL(`https://github.com/apps/${encodeURIComponent(config.appSlug)}/installations/new`);
    installationUrl.searchParams.set("state", installState);
    return c.redirect(installationUrl.toString(), 302);
  } catch {
    destination.searchParams.set("github", "failed");
    return c.redirect(destination.toString(), 302);
  }
});

hosting.get("/github/callback", async c => {
  const state = c.req.query("state") ?? "";
  const installationId = c.req.query("installation_id") ?? "";
  const destination = new URL("/hosting", c.env.PUBLIC_SITE_URL ?? "https://cloud.afuchat.com");
  if (!state || !/^\d+$/.test(installationId)) {
    destination.searchParams.set("github", "failed");
    return c.redirect(destination.toString(), 302);
  }

  try {
    const db = createDbClient(c.env);
    const stateRow = await db.consumeHostingOAuthState(await hashText(state));
    if (!stateRow) {
      destination.searchParams.set("github", "expired");
      return c.redirect(destination.toString(), 302);
    }
    if (
      !stateRow.github_user_id ||
      !stateRow.github_access_token_encrypted ||
      !stateRow.github_login ||
      !c.env.HOSTING_ENCRYPTION_KEY
    ) {
      destination.searchParams.set("github", "failed");
      return c.redirect(destination.toString(), 302);
    }
    const githubUserToken = await decryptHostingSecret(
      stateRow.github_access_token_encrypted,
      c.env.HOSTING_ENCRYPTION_KEY,
    );
    await db.clearHostingOAuthStateToken(await hashText(state));
    if (!await userCanAccessGitHubInstallation(githubUserToken, installationId)) {
      destination.searchParams.set("github", "unauthorized-installation");
      return c.redirect(destination.toString(), 302);
    }
    const config = requireGitHubConfiguration(c.env);
    const installation = await getGitHubInstallationDetails(config.appId, config.privateKey, installationId);
    if (String(installation.id) !== installationId) {
      destination.searchParams.set("github", "failed");
      return c.redirect(destination.toString(), 302);
    }

    const existing = await db.getGithubInstallationByInstallationId(installationId, stateRow.organization_id);
    if (existing) {
      await db.updateGithubInstallation(existing.id, {
        account_login: installation.account.login,
        account_type: installation.account.type,
        active: true,
        updated_at: new Date().toISOString(),
      });
    } else {
      await db.createGithubInstallation({
        user_id: stateRow.user_id,
        organization_id: stateRow.organization_id,
        installation_id: installationId,
        account_login: installation.account.login,
        account_type: installation.account.type,
        active: true,
      });
    }
    await db.logActivity({
      user_id: stateRow.user_id,
      action: "connect",
      resource: "hosting_github",
      resource_id: installationId,
      metadata: { accountLogin: installation.account.login },
    });
    destination.searchParams.set("github", "connected");
  } catch {
    destination.searchParams.set("github", "failed");
  }
  return c.redirect(destination.toString(), 302);
});

hosting.get("/github/installations", requireAuth, requireAccountAuth, async c => {
  try {
    const db = createDbClient(c.env);
    const installations = await db.getGithubInstallations(c.get("organizationId")!);
    return c.json({
      configured: githubConfigured(c.env),
      installations: installations.map(item => ({
        id: item.id,
        installationId: item.installation_id,
        accountLogin: item.account_login,
        accountType: item.account_type,
        createdAt: item.created_at,
      })),
    });
  } catch {
    return c.json({ error: "GitHub installations could not be loaded." }, 502);
  }
});

hosting.get("/github/installations/:installationId/repositories", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  try {
    if (!await rateLimit(db, `hosting:repositories:${c.get("userId")}`, 60)) {
      return c.json({ error: "Repository lookup is temporarily rate limited." }, 429);
    }
    const token = await installationToken(db, c.get("organizationId")!, c.req.param("installationId"), c.env);
    const repositories = await listGitHubInstallationRepositories(token);
    return c.json(repositories.map(asGitHubRepository));
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.get("/github/installations/:installationId/repositories/:owner/:repository/branches", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  try {
    if (!await rateLimit(db, `hosting:branches:${c.get("userId")}`, 60)) {
      return c.json({ error: "Branch lookup is temporarily rate limited." }, 429);
    }
    const token = await installationToken(db, c.get("organizationId")!, c.req.param("installationId"), c.env);
    const repositoryFullName = `${c.req.param("owner")}/${c.req.param("repository")}`;
    const branches = await listGitHubRepositoryBranches(token, repositoryFullName);
    return c.json(branches.map(name => ({ name })));
  } catch (error) {
    const result = requestError(error);
    console.error("hosting.github.branches.failed", {
      repository: `${c.req.param("owner")}/${c.req.param("repository")}`,
      installationId: c.req.param("installationId"),
      status: result.status,
      message: result.message,
    });
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

/**
 * Build settings for a repository the user just picked, so the dashboard can
 * show the framework, install/build commands and output directory right away
 * instead of only after the site is created.
 */
hosting.get("/github/installations/:installationId/repositories/:owner/:repository/build-settings", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  try {
    if (!await rateLimit(db, `hosting:build-settings:${c.get("userId")}`, 120)) {
      return c.json({ error: "Build settings lookup is temporarily rate limited." }, 429);
    }
    const requestedRoot = c.req.query("rootDirectory") ?? "";
    const rootDirectory = isSafeRelativePath(requestedRoot) ? requestedRoot : ".";
    const token = await installationToken(db, c.get("organizationId")!, c.req.param("installationId"), c.env);
    const repositoryFullName = `${c.req.param("owner")}/${c.req.param("repository")}`;
    // A monorepo root has no framework of its own, so the plan comes from the
    // workspace app that actually builds instead of the raw repository.
    const plan = await resolveBuildPlan(token, repositoryFullName, rootDirectory);
    return c.json({
      framework: plan.framework,
      // The runtime the site is actually created with: a server-rendered app
      // such as Next.js runs as an application, never as a static site.
      runtime: plan.runtime,
      installCommand: plan.installCommand,
      buildCommand: plan.buildCommand,
      outputDirectory: plan.outputDirectory,
      appDirectory: plan.directory,
    });
  } catch (error) {
    const result = requestError(error);
    console.error("hosting.build-settings.failed", {
      repository: `${c.req.param("owner")}/${c.req.param("repository")}`,
      status: result.status,
      message: result.message,
    });
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

// Sites are hosted in AfuCloud's own account, so there is nothing for a
// customer to choose or connect: this reports the one account sites deploy to.
hosting.get("/cloudflare/accounts", requireAuth, requireAccountAuth, async c => {
  try {
    return c.json([{
      id: cloudflarePlatformAccountId(c.env),
      name: "AfuCloud",
      type: null,
    }]);
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.get("/projects", requireAuth, requireAccountAuth, async c => {
  try {
    const db = createDbClient(c.env);
    const organizationId = c.get("organizationId")!;
    // Opening the hosting dashboard applies the plan, so a lapsed subscription
    // or a smaller plan pauses the sites it no longer covers before the list is
    // shown.
    const access = await enforceHostingSitePauses(db, c.env, c.get("userId")).catch(() => null);
    // A site that is no longer paused but still answers with the paused page is
    // put back, and one that predates readable addresses is published on the
    // address the list shows. Both run in the background so opening the
    // dashboard never waits on the provider.
    if (access) {
      const restore = restoreUnpausedSites(c.env, db, access.sites).catch(() => 0);
      const publish = ensureHostingSiteAddresses(db, c.env, access.sites).catch(() => undefined);
      try {
        c.executionCtx.waitUntil(restore);
        c.executionCtx.waitUntil(publish);
      } catch {
        await restore;
        await publish;
      }
    }
    const projects = await db.getHostingProjects(organizationId);
    const result = await Promise.all(projects.map(async project => {
      const deployments = await db.getHostingDeployments(project.id, organizationId);
      return {
        ...publicHostingProject(project),
        latestDeployment: deployments[0] ? publicDeployment(deployments[0]) : null,
        trafficMetricsAvailable: false,
        bandwidthMetricsAvailable: false,
      };
    }));
    return c.json(result);
  } catch {
    return c.json({ error: "Hosting projects could not be loaded." }, 502);
  }
});

/**
 * A hosting plan limit reached, answered with the plan's own wording so the
 * dashboard can offer the hosting upgrade instead of a generic failure.
 */
async function hostingLimitResponse(check: Promise<unknown>): Promise<Response | null> {
  try {
    await check;
    return null;
  } catch (error) {
    if (error instanceof HostingLimitError) {
      return Response.json(
        { error: error.message, upgradeRequired: true, product: "hosting" },
        { status: error.status },
      );
    }
    throw error;
  }
}

hosting.post("/projects", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const userId = c.get("userId");
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.projects")) return c.json(manageDenied, 403);
  if (!await rateLimit(db, `hosting:create:${userId}`, 10)) {
    return c.json({ error: "Too many hosting projects were created. Try again in a minute." }, 429);
  }
  // A new site keeps an active slot and immediately runs its first build, so
  // both hosting allowances are checked before any provider work starts.
  const siteLimit = await hostingLimitResponse(assertHostingSiteAllowance(db, c.env, userId));
  if (siteLimit) return siteLimit;
  const buildLimit = await hostingLimitResponse(assertBuildAllowance(db, c.env, userId));
  if (buildLimit) return buildLimit;
  const input = asRecord(await c.req.json().catch(() => ({})));
  const name = safeText(input?.name, 80);
  const installationId = safeText(input?.installationId, 80);
  const repositoryId = safeText(input?.repositoryId, 30);
  const repositoryFullName = safeText(input?.repositoryFullName, 250);
  const productionBranch = safeText(input?.productionBranch, 255);
  const rootDirectory = typeof input?.rootDirectory === "string" && isSafeRelativePath(input.rootDirectory)
    ? input.rootDirectory
    : null;
  const requestedFramework = normalizeFramework(input?.framework);
  const runtime = typeof input?.runtime === "string" && runtimeValues.has(input.runtime as Runtime)
    ? input.runtime as Runtime
    : "static";
  const installCommand = safeText(input?.installCommand, 300);
  const buildCommand = safeText(input?.buildCommand, 300);
  const outputDirectory = typeof input?.outputDirectory === "string"
    ? input.outputDirectory.trim()
    : "";
  const previewDeploymentsEnabled = input?.previewDeploymentsEnabled !== false;
  // Sites run on Cloudflare by default. Choosing AfuCloud's own server keeps the
  // site in a Docker container there instead of publishing it to the provider.
  const requestedProvider = input?.provider === "vps" ? "vps" : null;

  if (!name || !installationId || !repositoryId || !/^\d+$/.test(repositoryId) ||
      !repositoryFullName || !/^[^/]+\/[^/]+$/.test(repositoryFullName) ||
      !productionBranch || !rootDirectory ||
      (input?.runtime != null && !runtimeValues.has(input.runtime))) {
    return c.json({ error: "Project name, authorized repository, branch, and a safe root directory are required." }, 400);
  }
  if ((input?.installCommand != null && !installCommand) || (input?.buildCommand != null && !buildCommand)) {
    return c.json({ error: "Build commands must be 300 characters or fewer." }, 400);
  }
  if (outputDirectory && !isSafeRelativePath(outputDirectory)) {
    return c.json({ error: "Output directory must be a safe relative path inside the repository." }, 400);
  }
  if (input?.framework != null && !frameworkValues.has(input.framework)) {
    return c.json({ error: "Choose a supported static framework." }, 400);
  }
  // AfuCloud's own server runs Node.js and Python applications; the managed
  // provider cannot run either of them.
  if ((runtime === "python" || runtime === "node") && !requestedProvider) {
    return c.json({
      error: "Static sites and server-rendered Worker apps can be deployed today. Node.js servers, Python apps, and Docker need AfuCloud's own server.",
      runtimeUnavailable: true,
    }, 422);
  }

  let providerProjectName: string | null = null;
  let providerCreated = false;
  let savedProjectId: string | null = null;
  let accessToken: string | null = null;
  let providerAccountId: string | null = null;
  try {
    const installation = await db.getGithubInstallation(installationId, organizationId);
    if (!installation) return c.json({ error: "GitHub installation not found. Connect the account that owns this repository." }, 404);
    const token = await installationToken(db, organizationId, installationId, c.env);
    const repositories = await listGitHubInstallationRepositories(token);
    const repository = repositories.find(item =>
      String(item.id) === repositoryId && item.full_name.toLowerCase() === repositoryFullName.toLowerCase(),
    );
    if (!repository) return c.json({ error: "This repository is not available through the selected GitHub installation." }, 403);
    if (!repository.owner?.id) return c.json({ error: "GitHub did not provide the repository owner's identifier." }, 502);
    const branches = await listGitHubRepositoryBranches(token, repository.full_name);
    if (!branches.includes(productionBranch)) {
      return c.json({ error: "Select a branch that exists in the connected repository." }, 400);
    }

    // Sites deploy into AfuCloud's own hosting account. A VPS site needs no
    // provider account at all: it runs on AfuCloud's own server.
    if (!requestedProvider) {
      providerAccountId = cloudflarePlatformAccountId(c.env);
      accessToken = cloudflareTokenForProject(c.env);
    }

    // A monorepo root has no framework dependencies of its own, so an "auto"
    // site resolves the workspace app that really builds instead of publishing
    // the raw repository.
    const plan = requestedFramework === "auto"
      ? await resolveBuildPlan(token, repository.full_name, rootDirectory)
      : {
        framework: requestedFramework,
        ...(await frameworkCommands(token, repository.full_name, rootDirectory, requestedFramework)),
        directory: null,
      };
    const detectedFramework = plan.framework;
    // A server-rendered framework has no static files to publish, so its
    // runtime decides how the site is deployed: as an application, never as a
    // static upload. The plan already carries that runtime for the framework it
    // detected, Next.js included.
    const serverRendered = runtime === "worker" || plan.runtime === "worker";
    const projectRuntime: "static" | "worker" | "node" | "python" = requestedProvider
      // AfuCloud's server runs server-rendered apps as Node.js containers,
      // Python applications in a Python image, and everything else as a static
      // build behind nginx.
      // An explicitly requested application runtime wins: a plain Node.js or
      // Python server has no framework signature to detect it by.
      ? (runtime === "python" || runtime === "node"
        ? runtime
        : serverRendered ? "node" : "static")
      : (serverRendered ? "worker" : "static");
    // Only a static build has output files to publish; an application runs from
    // the repository itself.
    let resolvedOutputDirectory = projectRuntime === "static"
      ? outputDirectory || plan.outputDirectory || null
      : null;
    // A server-rendered site is built by AfuCloud's own build runner, so without
    // one the project would be created and then fail on its first deployment.
    // Refuse it here with the reason instead of leaving a site that cannot build.
    if (projectRuntime === "worker" && !runnerTarget(c.env, "cloudflare_workers")) {
      return c.json({
        error: "Server-rendered sites need AfuCloud's build service, which is not available right now. Try again later.",
        runtimeUnavailable: true,
      }, 422);
    }
    if (requestedProvider && !runnerTarget(c.env, "vps")) {
      return c.json({
        error: "AfuCloud's own server is not available right now. Try again later.",
        runtimeUnavailable: true,
      }, 422);
    }
    const resolvedInstallCommand = installCommand ?? plan.installCommand;
    const resolvedBuildCommand = buildCommand ?? plan.buildCommand;

    providerProjectName = projectSlug(name, organizationId);
    // The address people share is the site's own name, never the internal
    // provider project name that carries the organization and a random suffix.
    const platformHostname = await allocatePlatformHostname(db, name, hostingCnameDomain(c.env));
    // A configured build runner lets AfuCloud build the site itself and upload
    // the output to a direct-upload Pages project. Without one, a site that
    // needs no build is still published by direct upload straight from the
    // repository, while a site with build commands keeps the provider building
    // from the linked Git source.
    const needsBuild = Boolean(resolvedInstallCommand || resolvedBuildCommand);
    // A Worker site is created by its first deployment, so nothing is created
    // up front beyond the name it will deploy under.
    let providerProject: PagesProject | null = null;
    if (projectRuntime === "static" && !requestedProvider) {
      if (!accessToken || !providerAccountId) {
        throw new Error("AfuCloud hosting is not configured on this API.");
      }
      providerProject = await createPagesProject(accessToken, {
        accountId: providerAccountId,
        projectName: providerProjectName,
        buildMode: (buildRunnerUrl(c.env) || !needsBuild) ? "afucloud" : "provider",
        owner: repository.owner.login,
        ownerId: String(repository.owner.id),
        repositoryName: repository.name,
        repositoryId: String(repository.id),
        productionBranch,
        rootDirectory,
        installCommand: resolvedInstallCommand,
        buildCommand: resolvedBuildCommand,
        outputDirectory: resolvedOutputDirectory,
        previewsEnabled: previewDeploymentsEnabled,
      });
      providerCreated = true;

      // Every static site gets a platform-owned hostname so customers point DNS
      // at AfuCloud rather than the provider. Best-effort: the provider hostname
      // is the fallback when it cannot be attached. A Worker site gets its
      // platform hostname once the Worker exists, after its first deployment.
      await ensurePlatformHostingTarget(accessToken, c.env, providerAccountId, providerProjectName, platformHostname);
    }

    const project = await db.createHostingProject({
      user_id: userId,
      organization_id: organizationId,
      github_installation_id: installation.id,
      github_repository_id: repositoryId,
      repository_full_name: repository.full_name,
      repository_private: repository.private,
      name,
      slug: providerProjectName,
      production_branch: productionBranch,
      root_directory: rootDirectory,
      framework: detectedFramework,
      runtime: projectRuntime,
      provider: requestedProvider ??
        (projectRuntime === "worker" ? "cloudflare_workers" : "cloudflare_pages"),
      provider_account_id: providerAccountId,
      install_command: resolvedInstallCommand,
      build_command: resolvedBuildCommand,
      output_directory: resolvedOutputDirectory,
      run_command: null,
      preview_deployments_enabled: previewDeploymentsEnabled,
      provider_project_name: providerProject?.name || providerProjectName,
      platform_hostname: platformHostname,
    });
    if (!project) throw new Error("Hosting project could not be saved.");
    savedProjectId = project.id;

    const branch = await getGitHubRepositoryBranch(token, repository.full_name, productionBranch);
    const deployment = await createDeploymentRow(db, project, {
      environment: "production",
      trigger: "manual",
      branch: branch.name,
      commitSha: branch.commitSha,
      commitMessage: "Initial deployment",
    });
    await db.logActivity({
      user_id: userId,
      action: "create",
      resource: "hosting_project",
      resource_id: project.id,
      metadata: { repository: repository.full_name, provider: project.provider },
    });
    scheduleDeployment(c, c.env, db, deployment);
    return c.json({
      project: publicHostingProject(project),
      deployment: deployment ? publicDeployment(deployment) : null,
      providerUrl: providerProject?.subdomain ? `https://${providerProject.subdomain}` : null,
    }, 201);
  } catch (error) {
    if (providerCreated && providerProjectName && accessToken && providerAccountId) {
      await deletePagesProject(accessToken, providerAccountId, providerProjectName).catch(() => {});
    }
    if (savedProjectId) await db.deleteHostingProject(savedProjectId, organizationId).catch(() => {});
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.get("/projects/:projectId", requireAuth, requireAccountAuth, async c => {
  try {
    const db = createDbClient(c.env);
    const project = await ownedProject(db, c.req.param("projectId"), c.get("organizationId")!);
    if (!project) return c.json({ error: "Hosting project not found." }, 404);
    return c.json(publicHostingProject(project));
  } catch {
    return c.json({ error: "Hosting project could not be loaded." }, 502);
  }
});

hosting.patch("/projects/:projectId", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const userId = c.get("userId");
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.projects")) return c.json(manageDenied, 403);
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  const input = asRecord(await c.req.json().catch(() => ({})));
  if (!input) return c.json({ error: "Invalid project settings." }, 400);

  const update: Record<string, unknown> = {};
  // A site's provider is fixed at creation, so asking for another one here is a
  // move: the project keeps everything it has and its next deployment runs on
  // the new host.
  let movingToServer = false;
  if (input.provider !== undefined) {
    try {
      movingToServer = planProviderMove(project, input.provider) === "vps";
    } catch (error) {
      if (error instanceof MoveRejected) return c.json({ error: error.message }, error.status as 400 | 409 | 422);
      throw error;
    }
    if (movingToServer) {
      // A move deploys the site again, which needs the same permission as any
      // other deployment, and a connected server to deploy it to.
      if (!hasOrganizationPermission(c, "hosting.deploy")) return c.json(manageDenied, 403);
      if (!runnerTarget(c.env, "vps")) {
        return c.json({
          error: "AfuCloud's own server is not connected right now. Try again later.",
          runtimeUnavailable: true,
        }, 422);
      }
      update.provider = "vps";
    }
  }
  if (input.name !== undefined) {
    const name = safeText(input.name, 80);
    if (!name) return c.json({ error: "Project name must be 1–80 characters." }, 400);
    update.name = name;
  }
  if (input.productionBranch !== undefined) {
    const branch = safeText(input.productionBranch, 255);
    if (!branch) return c.json({ error: "Choose a valid production branch." }, 400);
    update.production_branch = branch;
  }
  if (input.rootDirectory !== undefined) {
    if (typeof input.rootDirectory !== "string" || !isSafeRelativePath(input.rootDirectory)) {
      return c.json({ error: "Root directory must be a safe relative path." }, 400);
    }
    update.root_directory = input.rootDirectory;
  }
  if (input.framework !== undefined) {
    const framework = normalizeFramework(input.framework);
    if (framework !== input.framework) return c.json({ error: "Choose a supported framework." }, 400);
    update.framework = framework;
  }
  for (const [inputName, column] of [
    ["installCommand", "install_command"],
    ["buildCommand", "build_command"],
  ] as const) {
    if (input[inputName] !== undefined) {
      const command = input[inputName] === null || input[inputName] === "" ? null : safeText(input[inputName], 300);
      if (input[inputName] !== null && input[inputName] !== "" && !command) {
        return c.json({ error: "Build commands must be 300 characters or fewer." }, 400);
      }
      update[column] = command;
    }
  }
  if (input.outputDirectory !== undefined) {
    if (input.outputDirectory !== null && input.outputDirectory !== "" &&
        (typeof input.outputDirectory !== "string" || !isSafeRelativePath(input.outputDirectory))) {
      return c.json({ error: "Output directory must be a safe relative path." }, 400);
    }
    update.output_directory = input.outputDirectory || null;
  }
  if (input.previewDeploymentsEnabled !== undefined) {
    if (typeof input.previewDeploymentsEnabled !== "boolean") return c.json({ error: "Preview setting must be true or false." }, 400);
    update.preview_deployments_enabled = input.previewDeploymentsEnabled;
  }
  if (!Object.keys(update).length) return c.json(publicHostingProject(project));
  const nextProject = { ...project, ...Object.fromEntries(Object.entries(update).map(([key, value]) => [key, value])) };
  if (nextProject.runtime !== "static" || nextProject.provider === "vps") {
    // A Worker site has no Pages project to reconfigure, and a site on AfuCloud's
    // own server has no provider project at all: its build settings are stored
    // here and used by the next deployment.
    const updated = await db.updateHostingProject(project.id, organizationId, update);
    if (!updated) return c.json({ error: "Hosting project settings could not be saved." }, 502);
    await db.logActivity({
      user_id: userId,
      action: "update",
      resource: "hosting_project",
      resource_id: project.id,
      metadata: { changedFields: Object.keys(update) },
    });
    if (movingToServer) await queueServerDeployment(c, db, updated);
    return c.json(publicHostingProject(updated));
  }

  try {
    const token = cloudflareTokenForProject(c.env);
    await updatePagesProject(token, project.provider_account_id, project.provider_project_name, {
      build_config: pagesBuildConfig(nextProject),
      // A directly uploaded site has no Git source to reconfigure.
      ...(projectNeedsBuild(nextProject) ? { source: { config: pagesSourceConfig(nextProject) } } : {}),
    });
    const updated = await db.updateHostingProject(project.id, organizationId, update);
    if (!updated) return c.json({ error: "Hosting project settings could not be saved." }, 502);
    await db.logActivity({
      user_id: userId,
      action: "update",
      resource: "hosting_project",
      resource_id: project.id,
      metadata: { changedFields: Object.keys(update) },
    });
    return c.json(publicHostingProject(updated));
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

// POST /v1/hosting/projects/:projectId/pause
// A person can pause a site by hand to free an active slot for another site.
hosting.post("/projects/:projectId/pause", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.projects")) return c.json(manageDenied, 403);
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  const updated = await db.updateHostingSitePause(project.id, project.user_id, {
    paused_at: new Date().toISOString(),
    pause_reason: "manual",
  });
  if (!updated) return c.json({ error: "The site could not be paused." }, 502);
  // A paused site stops serving, not just building: its addresses answer with
  // the paused page until it is resumed. The updated row is what says it is
  // paused, so that is the one the provider call reads.
  await pauseHostedSite(c.env, db, updated);
  await db.logActivity({
    user_id: c.get("userId"),
    action: "pause",
    resource: "hosting_project",
    resource_id: project.id,
  });
  return c.json(publicHostingProject(updated));
});

// POST /v1/hosting/projects/:projectId/resume
// Resuming is a swap: the plan keeps its number of active sites, so the person
// has to pause one before another can deploy again.
hosting.post("/projects/:projectId/resume", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.projects")) return c.json(manageDenied, 403);
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  const access = await hostingSiteAccess(db, c.env, project.user_id);
  const blocker = resumeBlocker(access.gate, activeProjects(access.sites).length);
  if (blocker) {
    return c.json({ error: blocker, upgradeRequired: true, limit: access.gate.limit }, 402);
  }
  const updated = await db.updateHostingSitePause(project.id, project.user_id, {
    paused_at: null,
    pause_reason: null,
  });
  if (!updated) return c.json({ error: "The site could not be resumed." }, 502);
  // Put back the deployment that was live before the pause, so the site serves
  // again without waiting for a rebuild.
  const restored = await resumeHostedSite(c.env, db, updated);
  await db.logActivity({
    user_id: c.get("userId"),
    action: "resume",
    resource: "hosting_project",
    resource_id: project.id,
  });
  if (!restored) {
    // The row is unpaused, but the site has not been put back yet. Saying so is
    // the point: a resume that silently leaves the paused page live is how an
    // unpaused site keeps answering as paused. The next dashboard load retries.
    return c.json({
      error: "The site is unpaused, but it could not be put back online yet. AfuCloud retries automatically, so it will be back shortly.",
      retrying: true,
    }, 502);
  }
  return c.json(publicHostingProject(updated));
});

hosting.delete("/projects/:projectId", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.projects")) return c.json(manageDenied, 403);
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  try {
    const token = cloudflareTokenForProject(c.env);
    // Clear the site out of the account completely: detach its hostnames and
    // remove their DNS records first, so no domain is left aimed at a site that
    // no longer exists.
    if (project.runtime === "worker") {
      await detachWorkerHostedSiteDomains(
        token,
        c.env,
        project.provider_account_id,
        project.provider_project_name,
      );
      try {
        await deleteWorkerScript(token, project.provider_account_id, project.provider_project_name);
      } catch (error) {
        if (!(error instanceof CloudflareRequestError && error.status === 404)) throw error;
      }
    } else {
      await detachHostedSiteDomains(
        token,
        c.env,
        project.provider_account_id,
        project.provider_project_name,
        project.platform_hostname,
      );
      try {
        await deletePagesProject(token, project.provider_account_id, project.provider_project_name);
      } catch (error) {
        // A Pages project that was already removed upstream must not block
        // deleting the AfuCloud record the user owns.
        if (!(error instanceof CloudflareRequestError && error.status === 404)) throw error;
      }
    }
    await db.deleteHostingProject(project.id, organizationId);
    await db.logActivity({
      user_id: c.get("userId"),
      action: "delete",
      resource: "hosting_project",
      resource_id: project.id,
      metadata: { providerProject: project.provider_project_name },
    });
    return c.json({ message: "Hosting project, deployment history, domains, and secrets were removed." });
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.get("/projects/:projectId/deployments", requireAuth, requireAccountAuth, async c => {
  try {
    const db = createDbClient(c.env);
    const organizationId = c.get("organizationId")!;
    const project = await ownedProject(db, c.req.param("projectId"), organizationId);
    if (!project) return c.json({ error: "Hosting project not found." }, 404);
    let deployments = await db.getHostingDeployments(project.id, organizationId);
    // Refresh in-flight builds on read so the dashboard shows the current stage
    // instead of waiting for the five-minute scheduled sweep.
    const active = deployments
      .filter(deployment => deployment.status === "deploying" && deployment.provider_deployment_id)
      .slice(0, 3);
    if (active.length) {
      await Promise.all(active.map(deployment =>
        synchronizeProviderDeployment(c.env, db, deployment).catch(() => undefined),
      ));
      deployments = await db.getHostingDeployments(project.id, organizationId);
    }
    return c.json(deployments.map(publicDeployment));
  } catch {
    return c.json({ error: "Deployment history could not be loaded." }, 502);
  }
});

hosting.post("/projects/:projectId/deployments", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const userId = c.get("userId");
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.deploy")) return c.json(manageDenied, 403);
  if (!await rateLimit(db, `hosting:deploy:${userId}`, 30)) {
    return c.json({ error: "Too many deployment requests. Try again in a minute." }, 429);
  }
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  if (project.paused_at) return c.json(pausedSite(project), 402);
  const buildLimit = await hostingLimitResponse(assertBuildAllowance(db, c.env, project.user_id));
  if (buildLimit) return buildLimit;
  const input = asRecord(await c.req.json().catch(() => ({})));
  const branchName = safeText(input?.branch, 255) ?? project.production_branch;
  try {
    const token = await installationToken(db, organizationId, project.github_installation_id, c.env);
    const branch = await getGitHubRepositoryBranch(token, project.repository_full_name, branchName);
    if (branch.name !== project.production_branch && !project.preview_deployments_enabled) {
      return c.json({ error: "Preview deployments are disabled for this project." }, 409);
    }
    const deployment = await createDeploymentRow(db, project, {
      environment: branch.name === project.production_branch ? "production" : "preview",
      trigger: "manual",
      branch: branch.name,
      commitSha: branch.commitSha,
    });
    if (!deployment) throw new Error("Deployment could not be queued.");
    scheduleDeployment(c, c.env, db, deployment);
    return c.json(publicDeployment(deployment), 202);
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.post("/projects/:projectId/deployments/:deploymentId/redeploy", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.deploy")) return c.json(manageDenied, 403);
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  if (project.paused_at) return c.json(pausedSite(project), 402);
  const source = await db.getHostingDeployment(c.req.param("deploymentId"), organizationId);
  if (!source || source.project_id !== project.id) return c.json({ error: "Deployment not found." }, 404);
  const buildLimit = await hostingLimitResponse(assertBuildAllowance(db, c.env, project.user_id));
  if (buildLimit) return buildLimit;
  try {
    const token = await installationToken(db, organizationId, project.github_installation_id, c.env);
    const branch = await getGitHubRepositoryBranch(token, project.repository_full_name, source.branch);
    const deployment = await createDeploymentRow(db, project, {
      environment: source.environment as DeploymentEnvironment,
      trigger: "redeploy",
      branch: branch.name,
      commitSha: branch.commitSha,
      commitMessage: source.commit_message,
      pullRequestNumber: source.pull_request_number,
      sourceDeploymentId: source.id,
    });
    if (!deployment) throw new Error("Redeployment could not be queued.");
    scheduleDeployment(c, c.env, db, deployment);
    return c.json(publicDeployment(deployment), 202);
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.post("/projects/:projectId/deployments/:deploymentId/rollback", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const userId = c.get("userId");
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.deploy")) return c.json(manageDenied, 403);
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  if (project.paused_at) return c.json(pausedSite(project), 402);
  const source = await db.getHostingDeployment(c.req.param("deploymentId"), organizationId);
  if (!source || source.project_id !== project.id || source.environment !== "production" ||
      source.status !== "ready") {
    return c.json({ error: "Choose a successful production deployment to roll back to." }, 409);
  }
  try {
    // A Worker site has no provider-side rollback: its previous commit is built
    // and deployed again, and the current version keeps serving until that
    // build succeeds.
    if (project.runtime === "worker") {
      // A Worker rollback rebuilds the previous commit, so it spends a build.
      const buildLimit = await hostingLimitResponse(assertBuildAllowance(db, c.env, project.user_id));
      if (buildLimit) return buildLimit;
      const deployment = await createDeploymentRow(db, project, {
        environment: "production",
        trigger: "rollback",
        branch: source.branch,
        commitSha: source.commit_sha,
        commitMessage: `Rollback to ${source.commit_sha.slice(0, 7)}`,
        sourceDeploymentId: source.id,
      });
      if (!deployment) throw new Error("Rollback could not be queued.");
      scheduleDeployment(c, c.env, db, deployment);
      await db.logActivity({
        user_id: userId,
        action: "rollback",
        resource: "hosting_deployment",
        resource_id: deployment.id,
        metadata: { projectId: project.id, sourceDeploymentId: source.id },
      });
      return c.json(publicDeployment(deployment), 202);
    }
    if (!source.provider_deployment_id) {
      return c.json({ error: "This deployment has no provider build to restore." }, 409);
    }
    const token = cloudflareTokenForProject(c.env);
    const providerDeployment = await rollbackPagesDeployment(
      token,
      project.provider_account_id,
      project.provider_project_name,
      source.provider_deployment_id,
    );
    const upstreamId = providerDeployment.id ?? providerDeployment.deployment_uuid;
    if (!upstreamId) throw new Error("AfuCloud did not return a rollback deployment identifier.");
    const deployment = await db.createHostingDeployment({
      user_id: userId,
      organization_id: organizationId,
      project_id: project.id,
      source_deployment_id: source.id,
      environment: "production",
      trigger: "rollback",
      branch: source.branch,
      commit_sha: source.commit_sha,
      commit_message: `Rollback to ${source.commit_sha.slice(0, 7)}`,
      status: "deploying",
      provider: project.provider,
      provider_deployment_id: upstreamId,
      deployment_url: providerDeployment.url ?? null,
      started_at: new Date().toISOString(),
    });
    await db.logActivity({
      user_id: userId,
      action: "rollback",
      resource: "hosting_deployment",
      resource_id: deployment?.id,
      metadata: { projectId: project.id, sourceDeploymentId: source.id },
    });
    return c.json(deployment ? publicDeployment(deployment) : null, 202);
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.get("/deployments/:deploymentId/logs", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  const deployment = await db.getHostingDeployment(c.req.param("deploymentId"), organizationId);
  if (!deployment) return c.json({ error: "Deployment not found." }, 404);
  const project = await ownedProject(db, deployment.project_id, organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  if (!deployment.provider_deployment_id) {
    return c.json({ logs: await db.getHostingDeploymentLogs(deployment.id), source: "afucloud" });
  }
  try {
    const token = cloudflareTokenForProject(c.env);
    const providerLogs: PagesLog[] = await getPagesDeploymentLogs(
      token,
      project.provider_account_id,
      project.provider_project_name,
      deployment.provider_deployment_id,
    );
    const storedSecrets = await db.getHostingEnvironmentVariables(project.id, organizationId);
    if (storedSecrets.length && !c.env.HOSTING_ENCRYPTION_KEY) {
      return c.json({ error: "Build logs are hidden until secret redaction is available." }, 503);
    }
    const secretValues = c.env.HOSTING_ENCRYPTION_KEY
      ? await Promise.all(storedSecrets.map(item => decryptHostingSecret(item.encrypted_value, c.env.HOSTING_ENCRYPTION_KEY!)))
      : [];
    const logs = providerLogs.slice(-500).map((entry, index) => ({
      deployment_id: deployment.id,
      sequence: index,
      level: ["debug", "info", "warn", "error"].includes((entry.level ?? "").toLowerCase())
        ? (entry.level ?? "info").toLowerCase()
        : "info",
      stage: safeText(entry.stage, 100) ?? "build",
      message: redactSecretValues(
        typeof entry.line === "string" ? entry.line : typeof entry.message === "string" ? entry.message : "",
        secretValues,
      ),
      created_at: entry.ts ?? entry.timestamp ?? null,
    }));
    await db.insertHostingDeploymentLogs(logs).catch(() => {});
    return c.json({
      logs: logs.map(log => ({
        sequence: log.sequence,
        level: log.level,
        stage: log.stage,
        message: log.message,
        createdAt: log.created_at,
      })),
      source: "cloudflare_pages",
    });
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.get("/projects/:projectId/environment-variables", requireAuth, requireAccountAuth, async c => {
  try {
    const db = createDbClient(c.env);
    const organizationId = c.get("organizationId")!;
    const project = await ownedProject(db, c.req.param("projectId"), organizationId);
    if (!project) return c.json({ error: "Hosting project not found." }, 404);
    const variables = await db.getHostingEnvironmentVariables(project.id, organizationId);
    return c.json(variables.map(item => ({
      id: item.id,
      name: item.name,
      environment: item.environment,
      createdAt: item.created_at,
      updatedAt: item.updated_at,
    })));
  } catch {
    return c.json({ error: "Environment variables could not be loaded." }, 502);
  }
});

hosting.put("/projects/:projectId/environment-variables", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const userId = c.get("userId");
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.environment")) return c.json(manageDenied, 403);
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  const input = asRecord(await c.req.json().catch(() => ({})));
  const name = safeText(input?.name, 128);
  const value = typeof input?.value === "string" ? input.value : null;
  const environment = input?.environment;
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) ||
      value === null || value.length > 8000 ||
      (environment !== "production" && environment !== "preview")) {
    return c.json({ error: "Provide a valid variable name, value, and environment." }, 400);
  }
  if (!c.env.HOSTING_ENCRYPTION_KEY) {
    return c.json({ error: "Hosting secret encryption is not configured on the AfuCloud API Worker." }, 503);
  }
  try {
    const existing = await db.getHostingEnvironmentVariables(project.id, organizationId, environment);
    const oldValue = existing.find(item => item.name === name) ?? null;
    const encryptedValue = await encryptHostingSecret(value, c.env.HOSTING_ENCRYPTION_KEY);
    await db.upsertHostingEnvironmentVariable({
      user_id: userId,
      organization_id: organizationId,
      project_id: project.id,
      environment,
      name,
      encrypted_value: encryptedValue,
      updated_at: new Date().toISOString(),
    });
    try {
      const token = cloudflareTokenForProject(c.env);
      await configurePagesEnvironment(db, c.env, project, token);
    } catch (error) {
      if (oldValue) {
        await db.upsertHostingEnvironmentVariable({ ...oldValue, encrypted_value: oldValue.encrypted_value });
      } else {
        const current = (await db.getHostingEnvironmentVariables(project.id, organizationId, environment))
          .find(item => item.name === name);
        if (current) await db.deleteHostingEnvironmentVariable(current.id, project.id, organizationId);
      }
      throw error;
    }
    await db.logActivity({
      user_id: userId,
      action: "set",
      resource: "hosting_environment_variable",
      resource_id: project.id,
      metadata: { name, environment },
    });
    const saved = (await db.getHostingEnvironmentVariables(project.id, organizationId, environment)).find(item => item.name === name);
    return c.json(saved ? {
      id: saved.id,
      name: saved.name,
      environment: saved.environment,
      createdAt: saved.created_at,
      updatedAt: saved.updated_at,
    } : null);
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.delete("/projects/:projectId/environment-variables/:variableId", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const userId = c.get("userId");
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.environment")) return c.json(manageDenied, 403);
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  try {
    const variables = await db.getHostingEnvironmentVariables(project.id, organizationId);
    const variable = variables.find(item => item.id === c.req.param("variableId"));
    if (!variable) return c.json({ error: "Environment variable not found." }, 404);
    await db.deleteHostingEnvironmentVariable(variable.id, project.id, organizationId);
    try {
      const token = cloudflareTokenForProject(c.env);
      await configurePagesEnvironment(db, c.env, project, token);
    } catch (error) {
      await db.upsertHostingEnvironmentVariable(variable);
      throw error;
    }
    await db.logActivity({
      user_id: userId,
      action: "delete",
      resource: "hosting_environment_variable",
      resource_id: project.id,
      metadata: { name: variable.name, environment: variable.environment },
    });
    return c.json({ message: "Environment variable removed." });
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.get("/projects/:projectId/domains", requireAuth, requireAccountAuth, async c => {
  try {
    const db = createDbClient(c.env);
    const organizationId = c.get("organizationId")!;
    const project = await ownedProject(db, c.req.param("projectId"), organizationId);
    if (!project) return c.json({ error: "Hosting project not found." }, 404);
    const domains = await db.getHostingDomains(project.id, organizationId);
    const target = await hostingTargetForProject(db, c.env, organizationId, project);
    const addresses = await resolvePlatformAddresses(target);
    return c.json(await Promise.all(
      domains.map(async domain => {
        const dns = await dnsForHostname(domain.hostname, target, addresses);
        // A root domain carries its www host, so every record the site needs is
        // shown and copied together instead of one value at a time.
        const www = dns.apex
          ? domains.find(item => item.hostname === `www.${domain.hostname}`) ?? null
          : null;
        return {
          ...publicDomain(domain, dns),
          www: www ? publicDomain(www, { apex: false, record: hostingDnsRecord(false, target, addresses) }) : null,
        };
      }),
    ));
  } catch {
    return c.json({ error: "Hosting domains could not be loaded." }, 502);
  }
});

hosting.post("/projects/:projectId/domains", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const userId = c.get("userId");
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.domains")) return c.json(manageDenied, 403);
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  const input = asRecord(await c.req.json().catch(() => ({})));
  const hostname = validateHostname(input?.hostname);
  if (!hostname) return c.json({ error: "Enter a valid fully qualified domain name." }, 400);
  const apex = await isApexHostname(hostname);
  // A root domain brings its www host along unless the person opts out, so the
  // plan's domain allowance is charged for both before anything is attached.
  const forwardWww = apex && input?.forwardWww !== false;
  const domainLimit = await hostingLimitResponse(
    assertHostingDomainAllowance(db, c.env, userId, forwardWww ? 2 : 1),
  );
  if (domainLimit) return domainLimit;
  try {
    const token = cloudflareTokenForProject(c.env);
    const attached = await attachProjectDomain(c.env, token, project, hostname);
    const domain = await db.createHostingDomain({
      user_id: userId,
      organization_id: organizationId,
      project_id: project.id,
      hostname,
      verification_token: null,
      verification_status: attached.state.verificationStatus,
      ssl_status: attached.state.sslStatus,
      provider_domain_id: attached.providerDomainId,
    });
    if (!domain) throw new Error("The custom domain could not be saved.");
    await db.logActivity({
      user_id: userId,
      action: "add",
      resource: "hosting_domain",
      resource_id: domain.id,
      metadata: { projectId: project.id, hostname },
    });
    const target = await projectPlatformTarget(c.env, token, project);
    const addresses = await resolvePlatformAddresses(target);
    // Hosting and DNS are one product: when the domain lives in the connected
    // account, adding it here also points it at the site.
    const dns = await pointHostingDomainAtSite(token, hostname, target, { apex, addresses });
    // A root domain and its www host belong together by default, so the root
    // forwards to www instead of one of them being left half-configured.
    const www = forwardWww
      ? await attachWwwHostname(db, token, project, organizationId, userId, hostname, target, addresses)
      : null;
    const wwwRedirect = forwardWww
      ? www
        ? await forwardApexToWww(token, hostname)
        : null
      : { configured: false, message: `www.${hostname} was left free for another site.` };
    return c.json({
      ...publicDomain(domain, { apex, record: hostingDnsRecord(apex, target, addresses) }),
      dns,
      www: www
        ? publicDomain(www, { apex: false, record: hostingDnsRecord(false, target, addresses) })
        : null,
      wwwRedirect,
    }, 201);
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.post("/projects/:projectId/domains/:domainId/verify", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.domains")) return c.json(manageDenied, 403);
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  const domain = await db.getHostingDomain(c.req.param("domainId"), organizationId);
  if (!domain || domain.project_id !== project.id) return c.json({ error: "Hosting domain not found." }, 404);
  try {
    const token = cloudflareTokenForProject(c.env);
    const domains = await projectProviderDomains(token, project);
    const providerDomain = domains.find(item => item.name.toLowerCase() === domain.hostname.toLowerCase());
    if (!providerDomain) return c.json({ error: "AfuCloud no longer reports this domain. Remove it and add it again." }, 409);
    const state = mapPagesDomain(providerDomain);
    const updated = await db.updateHostingDomain(domain.id, organizationId, {
      verification_status: state.verificationStatus,
      ssl_status: state.sslStatus,
      provider_domain_id: providerDomain.id ?? domain.provider_domain_id,
      updated_at: new Date().toISOString(),
    });
    if (!updated) throw new Error("Hosting domain status could not be saved.");
    const target = await projectPlatformTarget(c.env, token, project);
    return c.json({
      ...publicDomain(updated, await dnsForHostname(updated.hostname, target, await resolvePlatformAddresses(target))),
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

hosting.delete("/projects/:projectId/domains/:domainId", requireAuth, requireAccountAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  if (!hasOrganizationPermission(c, "hosting.domains")) return c.json(manageDenied, 403);
  const project = await ownedProject(db, c.req.param("projectId"), organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);
  const domain = await db.getHostingDomain(c.req.param("domainId"), organizationId);
  if (!domain || domain.project_id !== project.id) return c.json({ error: "Hosting domain not found." }, 404);
  try {
    const token = cloudflareTokenForProject(c.env);
    await detachProjectDomain(token, project, domain.hostname);
    await db.deleteHostingDomain(domain.id, organizationId);
    // A removed root domain must not keep forwarding to a www host that no
    // longer serves this site.
    await removeApexWwwRedirect(token, domain.hostname);
    return c.json({ message: "Custom domain removed from this Pages project." });
  } catch (error) {
    const result = requestError(error);
    return c.json({ error: result.message }, result.status as 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503);
  }
});

// Server-to-server build outcome callback from the AfuCloud build runner. It
// authenticates with the shared runner secret instead of user authentication,
// so no requireAuth middleware guards this route.
hosting.post("/builds/callback", async c => {
  const db = createDbClient(c.env);
  const runnerToken = buildRunnerToken(c.env);
  if (!runnerToken) return c.json({ error: "Build runner callbacks are not configured." }, 503);
  if ((c.req.header("authorization") ?? "") !== `Bearer ${runnerToken}`) {
    return c.json({ error: "Build runner authentication failed." }, 401);
  }
  const body = asRecord(await c.req.json().catch(() => ({})));
  const deploymentId = typeof body?.deploymentId === "string" && body.deploymentId ? body.deploymentId : null;
  const organizationId = typeof body?.organizationId === "string" && body.organizationId ? body.organizationId : null;
  if (!body || !deploymentId || !organizationId) {
    return c.json({ error: "Deployment and organization identifiers are required." }, 400);
  }
  const ok = body.ok === true;
  const now = new Date().toISOString();
  const update: Record<string, unknown> = ok
    ? {
        // The build finished, but Cloudflare still has to assign the site's
        // AfuCloud address, and that address is the preview the customer is
        // offered. The deployment stays in flight until the address answers.
        status: "deploying",
        deployment_url: typeof body.deploymentUrl === "string" && body.deploymentUrl ? body.deploymentUrl : null,
        error_code: null,
        error_message: null,
        completed_at: null,
      }
    : {
        status: "failed",
        error_code: typeof body.errorCode === "string" && body.errorCode ? body.errorCode : "build_failed",
        error_message: typeof body.errorMessage === "string" && body.errorMessage
          ? body.errorMessage
          : "AfuCloud could not build this site. Check the build settings and try again.",
      };
  if (!ok) update.completed_at = now;
  update.locked_at = null;
  update.lease_token_hash = null;
  update.updated_at = now;
  await db.updateHostingDeployment(deploymentId, organizationId, update);

  if (ok) {
    // Attach the site's address and publish the deployment only once that
    // address answers, so the dashboard never offers a preview that is still
    // being assigned by Cloudflare.
    c.executionCtx.waitUntil(
      finalizeRunnerDeployment(c.env, db, deploymentId, organizationId).catch(() => {}),
    );
  }

  if (typeof body.log === "string" && body.log) {
    // Best-effort: a lost build log line must never fail the callback.
    const logText = body.log;
    c.executionCtx.waitUntil((async () => {
      try {
        const deployment = await db.getHostingDeployment(deploymentId, organizationId);
        const secrets: string[] = [];
        if (deployment && c.env.HOSTING_ENCRYPTION_KEY) {
          const stored = await db.getHostingEnvironmentVariables(deployment.project_id, organizationId);
          if (stored.length) {
            for (const item of stored) {
              secrets.push(await decryptHostingSecret(item.encrypted_value, c.env.HOSTING_ENCRYPTION_KEY!));
            }
          }
        }
        // The deployment already logged its first line at sequence 0, and log
        // rows ignore duplicates on (deployment, sequence), so the build
        // transcript has to take the next free slot or it would be dropped.
        const existing = await db.getHostingDeploymentLogs(deploymentId).catch(() => [] as any[]);
        const nextSequence = existing.reduce(
          (max: number, item: any) => Math.max(max, Number(item.sequence) || 0),
          -1,
        ) + 1;
        await db.insertHostingDeploymentLogs([{
          deployment_id: deploymentId,
          sequence: nextSequence,
          level: "info",
          stage: "build",
          message: redactSecretValues(logText, secrets),
        }]);
      } catch {
        // Ignored: build logs are best-effort.
      }
    })().catch(() => {}));
  }
  return c.json({ ok: true });
});

hosting.post("/webhooks/github", async c => {
  const secret = c.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) return c.json({ error: "GitHub webhook delivery is not configured." }, 503);
  const contentLength = Number(c.req.header("content-length") ?? "0");
  if (contentLength > GITHUB_WEBHOOK_MAX_BYTES) return c.json({ error: "Webhook payload is too large." }, 413);
  const body = await c.req.text();
  if (body.length > GITHUB_WEBHOOK_MAX_BYTES) return c.json({ error: "Webhook payload is too large." }, 413);
  if (!await verifyGitHubWebhookSignature(body, c.req.header("x-hub-signature-256") ?? null, secret)) {
    return c.json({ error: "Webhook signature is invalid." }, 401);
  }

  const deliveryId = c.req.header("x-github-delivery") ?? "";
  const event = c.req.header("x-github-event") ?? "";
  if (!/^[A-Za-z0-9-]{1,100}$/.test(deliveryId)) return c.json({ error: "Webhook delivery ID is invalid." }, 400);
  const payload = asRecord(JSON.parse(body));
  if (!payload) return c.json({ error: "Webhook payload is invalid." }, 400);
  const installationId = payload.installation?.id != null ? String(payload.installation.id) : null;
  const db = createDbClient(c.env);
  try {
    if (installationId && !await rateLimit(db, `hosting:webhook:${installationId}`, 120)) {
      return c.json({ error: "GitHub webhook delivery is temporarily rate limited." }, 429);
    }
    const claimed = await db.claimHostingWebhookDelivery(deliveryId, event, installationId);
    if (!claimed) return c.json({ received: true, duplicate: true });

    let accepted = 0;
    if (event === "installation" && payload.action === "deleted" && installationId) {
      const installations = await db.getGithubInstallationRowsByInstallationId(installationId);
      for (const installation of installations) {
        await db.updateGithubInstallation(installation.id, {
          active: false,
          updated_at: new Date().toISOString(),
        });
      }
    } else if (event === "push" && installationId) {
      const repository = asRecord(payload.repository);
      const ref = typeof payload.ref === "string" ? payload.ref.replace(/^refs\/heads\//, "") : "";
      const sha = payload.after;
      if (repository && /^\d+$/.test(String(repository.id ?? "")) && ref && validCommitSha(sha)) {
        const installations = (await db.getGithubInstallationRowsByInstallationId(installationId))
          .filter(installation => installation.active);
        for (const installation of installations) {
          // A paused site does not publish, so a push never queues a build for it.
          const projects = (await db.getHostingProjects(installation.organization_id)).filter(project =>
            !project.paused_at &&
            project.github_repository_id === String(repository.id) &&
            (project.production_branch === ref || project.preview_deployments_enabled),
          );
          for (const project of projects) {
            try {
              await assertBuildAllowance(db, c.env, project.user_id);
            } catch {
              // Over the hosting plan's monthly build allowance: the push is
              // ignored instead of failing the whole delivery.
              continue;
            }
            const production = project.production_branch === ref;
            const deployment = await createDeploymentRow(db, project, {
              environment: production ? "production" : "preview",
              trigger: "push",
              branch: ref,
              commitSha: sha,
              commitMessage: safeText(payload.head_commit?.message, 4000),
              sourceDeliveryId: deliveryId,
            });
            if (deployment) {
              accepted += 1;
              scheduleDeployment(c, c.env, db, deployment);
            }
          }
        }
      }
    } else if (event === "pull_request" && installationId) {
      const action = payload.action;
      const pullRequest = asRecord(payload.pull_request);
      const repository = asRecord(payload.repository);
      const head = asRecord(pullRequest?.head);
      const headRepository = asRecord(head?.repo);
      const base = asRecord(pullRequest?.base);
      const baseRepository = asRecord(base?.repo);
      const branch = typeof head?.ref === "string" ? head.ref : "";
      const sha = head?.sha;
      const sameRepository = String(headRepository?.id ?? "") === String(baseRepository?.id ?? "");
      if (
        ["opened", "reopened", "synchronize"].includes(String(action)) &&
        repository &&
        sameRepository &&
        validCommitSha(sha) &&
        branch &&
        /^\d+$/.test(String(repository.id ?? ""))
      ) {
        const installations = (await db.getGithubInstallationRowsByInstallationId(installationId))
          .filter(installation => installation.active);
        for (const installation of installations) {
          const projects = (await db.getHostingProjects(installation.organization_id)).filter(project =>
            !project.paused_at &&
            project.github_repository_id === String(repository.id) &&
            project.preview_deployments_enabled,
          );
          for (const project of projects) {
            try {
              await assertBuildAllowance(db, c.env, project.user_id);
            } catch {
              continue;
            }
            const deployment = await createDeploymentRow(db, project, {
              environment: "preview",
              trigger: "pull_request",
              branch,
              commitSha: sha,
              commitMessage: safeText(pullRequest?.title, 4000),
              pullRequestNumber: typeof pullRequest?.number === "number" ? pullRequest.number : null,
              sourceDeliveryId: deliveryId,
            });
            if (deployment) {
              accepted += 1;
              scheduleDeployment(c, c.env, db, deployment);
            }
          }
        }
      }
    }

    await db.updateHostingWebhookDelivery(deliveryId, accepted ? "processed" : "ignored");
    return c.json({ received: true, queuedDeployments: accepted });
  } catch {
    await db.updateHostingWebhookDelivery(deliveryId, "failed").catch(() => {});
    return c.json({ error: "GitHub webhook could not be processed. GitHub can safely retry this delivery." }, 503);
  }
});

export default hosting;
