import type { DbClient, Env } from "../types";
import {
  createGitHubInstallationToken,
  hashText,
  listGitHubRepositoryFiles,
  randomUrlSafeToken,
} from "@workspace/hosting-core";
import {
  deploymentReadyAt,
  isProductionDeployment,
  previewUnavailableMessage,
  verifyPreview,
} from "./hosting-preview-check";
import { getCloudflarePlatformAccessToken } from "./cloudflare-account-token";
import {
  ensurePlatformHostingTarget,
  platformHostingTarget,
  releasePlatformHostnameFromPages,
} from "./hosting-dns";
import { ensureWorkerPlatformHostname } from "./cloudflare-workers";
import {
  createDirectUploadPagesDeployment,
  createPagesDeployment,
  getPagesDeployment,
  getPagesProject,
  normalizedPagesStatus,
  type PagesDeployment,
} from "./cloudflare-pages";
import { buildRunnerUrl, dispatchSiteBuild, runnerTarget } from "./build-dispatch";
import { CLOUDFLARE_GITHUB_LINK_MESSAGE, isGitHubLinkError } from "./hosting-errors";

/**
 * The address a site is published on: its stored AfuCloud hostname, or the one
 * derived from the provider project name for a row that has none yet.
 */
function platformSiteUrlFor(env: Env, project: any): string {
  return `https://${platformHostingTarget(env, project.provider_project_name, project.platform_hostname)}`;
}

async function installationToken(env: Env, installationId: string): Promise<string> {
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) {
    throw new Error("GitHub App hosting is not configured on the AfuCloud API Worker.");
  }
  const token = await createGitHubInstallationToken(
    env.GITHUB_APP_ID,
    env.GITHUB_APP_PRIVATE_KEY,
    installationId,
  );
  return token.token;
}

function deploymentLog(deploymentId: string, sequence: number, stage: string, message: string) {
  return {
    deployment_id: deploymentId,
    sequence,
    level: "info",
    stage,
    message: message.slice(0, 8000),
  };
}

/**
 * How a Pages project with no Git source is published. A site with a build step
 * is only ever produced by the AfuCloud build service: uploading the
 * repository's source files would publish an unbuilt app.
 */
export function directUploadPublishPlan(input: {
  runnerConfigured: boolean;
  needsBuild: boolean;
}): "runner" | "files" | "unavailable" {
  if (input.runnerConfigured) return "runner";
  return input.needsBuild ? "unavailable" : "files";
}

export function siteNeedsBuild(project: {
  install_command?: string | null;
  build_command?: string | null;
}): boolean {
  return Boolean(project.build_command?.trim() || project.install_command?.trim());
}

/** An infrastructure failure that a later attempt can still complete. */
function retryableBuildServiceError(message: string): Error {
  const error = new Error(message);
  (error as { retryable?: boolean }).retryable = true;
  return error;
}

function providerFailure(error: unknown): { status: number; code: string; message: string; retryable: boolean } {
  // A build service that is missing or unreachable is infrastructure, not a
  // rejected deployment: the scheduled pass retries it instead of failing it.
  if (typeof error === "object" && error !== null && (error as { retryable?: unknown }).retryable === true) {
    return {
      status: 503,
      code: "hosting_build_unavailable",
      message: error instanceof Error && error.message
        ? error.message
        : "AfuCloud's build service is not available for this deployment. AfuCloud will retry it automatically.",
      retryable: true,
    };
  }
  const status = typeof error === "object" && error !== null && "status" in error
    ? Number((error as { status?: unknown }).status)
    : 0;
  if (isGitHubLinkError(error)) {
    return {
      status: 403,
      code: "cloudflare_pages_github_not_linked",
      message: CLOUDFLARE_GITHUB_LINK_MESSAGE,
      retryable: false,
    };
  }
  if (status === 401 || status === 403) {
    return {
      status,
      code: "cloudflare_pages_permission",
      message: "AfuCloud needs permission to deploy this site. Reconnect hosting and approve the permissions.",
      retryable: false,
    };
  }
  if (status === 404) {
    return {
      status,
      code: "cloudflare_pages_project_missing",
      message: "This site's hosting target is missing or no longer accessible.",
      retryable: false,
    };
  }
  if (status === 429 || status >= 500) {
    return {
      status,
      code: "cloudflare_pages_temporary_error",
      message: "Hosting is temporarily unavailable. AfuCloud will retry this deployment.",
      retryable: true,
    };
  }
  return {
    status,
    code: "cloudflare_pages_rejected",
    message: "Hosting rejected this deployment. Check the repository and build settings, then retry.",
    retryable: false,
  };
}

function providerDeploymentId(deployment: PagesDeployment): string | null {
  return deployment.id ?? deployment.deployment_uuid ?? null;
}

export async function processHostingDeploymentById(
  env: Env,
  db: DbClient,
  deploymentId: string,
): Promise<void> {
  const leaseTokenHash = await hashText(randomUrlSafeToken());
  const deployment = await db.claimHostingDeploymentById(deploymentId, leaseTokenHash);
  if (!deployment) return;

  const finish = async (data: Record<string, unknown>) => {
    await db.updateHostingDeploymentByLease(deployment.id, leaseTokenHash, {
      ...data,
      locked_at: null,
      lease_token_hash: null,
      updated_at: new Date().toISOString(),
    });
  };

  const project = await db.getHostingProject(deployment.project_id, deployment.organization_id);
  if (!project) {
    await finish({
      status: "failed",
      error_code: "hosting_project_missing",
      error_message: "The hosting project was removed before this deployment started.",
      completed_at: new Date().toISOString(),
    });
    return;
  }
  // A VPS site runs on AfuCloud's own server, so it supports the runtimes that
  // server can host: static builds and Node.js applications.
  const vps = project.provider === "vps";
  const providerSupported =
    project.provider === "cloudflare_pages" ||
    project.provider === "cloudflare_workers" ||
    vps;
  const runtimeSupported = vps
    ? project.runtime === "static" || project.runtime === "node"
    : project.runtime === "static" || project.runtime === "worker";
  if (!providerSupported || !runtimeSupported) {
    await finish({
      status: "failed",
      error_code: "runtime_not_available",
      error_message: "This runtime is not available yet. No customer build command was run.",
      completed_at: new Date().toISOString(),
    });
    return;
  }
  const installation = await db.getGithubInstallation(project.github_installation_id, project.organization_id);
  if (!installation) {
    await finish({
      status: "failed",
      error_code: "github_installation_unavailable",
      error_message: "The GitHub App is no longer connected. Reconnect GitHub before deploying again.",
      completed_at: new Date().toISOString(),
    });
    return;
  }
  if (!project.provider_project_name || (!vps && !project.provider_account_id)) {
    await finish({
      status: "failed",
      error_code: "provider_not_configured",
      error_message: "AfuCloud hosting is not fully configured for this site.",
      completed_at: new Date().toISOString(),
    });
    return;
  }

  // A Worker site is always built by the AfuCloud build runner: the framework's
  // own plugin produces the Worker bundle and the runner deploys it. A VPS site
  // is built by the runner installed on AfuCloud's own server, which then keeps
  // it running in a container behind Caddy.
  if (project.runtime === "worker" || vps) {
    if (!runnerTarget(env, project.provider)) {
      await finish({
        status: "failed",
        error_code: "hosting_build_unavailable",
        error_message: "AfuCloud could not start the build for this deployment. Try again later.",
        completed_at: new Date().toISOString(),
      });
      return;
    }
    try {
      const dispatched = await dispatchSiteBuild(env, db, { deployment, project, installation });
      if (!dispatched.dispatched) {
        await finish({
          status: "failed",
          error_code: "hosting_build_unavailable",
          error_message: "AfuCloud could not start the build for this deployment. Try again later.",
          completed_at: new Date().toISOString(),
        });
        return;
      }
      await finish({
        status: "deploying",
        error_code: null,
        error_message: null,
        completed_at: null,
      });
      await db.insertHostingDeploymentLogs([
        deploymentLog(
          deployment.id,
          0,
          "build",
          vps
            ? "AfuCloud is building this deployment on its own server."
            : "AfuCloud is building this Worker deployment.",
        ),
      ]).catch(() => {});
    } catch (error) {
      const failure = providerFailure(error);
      const willRetry = failure.retryable && deployment.attempts < deployment.max_attempts;
      const retryDelayMs = Math.min(5 * 60_000, 15_000 * 2 ** Math.max(0, deployment.attempts - 1));
      await finish({
        status: willRetry ? "queued" : "failed",
        available_at: willRetry
          ? new Date(Date.now() + retryDelayMs).toISOString()
          : deployment.available_at,
        error_code: failure.code,
        error_message: failure.message,
        completed_at: willRetry ? null : new Date().toISOString(),
      });
    }
    return;
  }

  try {
    const accessToken = getCloudflarePlatformAccessToken(env);
    // A project with no Git source is published by AfuCloud itself: a
    // configured build runner builds the site, otherwise its files are uploaded
    // straight from the customer's repository, so publishing never depends on
    // the provider's Git app having access to that repository.
    const pagesProject = await getPagesProject(
      accessToken,
      project.provider_account_id,
      project.provider_project_name,
    );
    const directUpload = !pagesProject.source;
    const plan = directUpload
      ? directUploadPublishPlan({
          runnerConfigured: Boolean(buildRunnerUrl(env)),
          needsBuild: siteNeedsBuild(project),
        })
      : "provider";
    if (plan === "unavailable") {
      // Nothing on this Worker can build the site, and its source files are not
      // a publishable site, so the deployment waits for a worker that can build
      // it instead of failing as if hosting had rejected it.
      throw retryableBuildServiceError(
        "AfuCloud's build service is not available for this deployment. AfuCloud will retry it automatically.",
      );
    }
    if (plan === "runner") {
      const dispatched = await dispatchSiteBuild(env, db, { deployment, project, installation });
      if (!dispatched.dispatched) {
        await finish({
          status: "failed",
          error_code: "hosting_build_unavailable",
          error_message: "AfuCloud could not start the build for this deployment. Try again later.",
          completed_at: new Date().toISOString(),
        });
        return;
      }
      // The build runner reports the outcome through the hosting build
      // callback, so the deployment stays in flight without a completion time.
      await finish({
        status: "deploying",
        error_code: null,
        error_message: null,
        completed_at: null,
      });
      await db.insertHostingDeploymentLogs([
        deploymentLog(deployment.id, 0, "build", "AfuCloud is building this deployment."),
      ]).catch(() => {});
      return;
    }
    let uploadedFiles = 0;
    let providerDeployment: PagesDeployment;
    if (directUpload) {
      const files = await listGitHubRepositoryFiles(
        await installationToken(env, installation.installation_id),
        project.repository_full_name,
        deployment.commit_sha || deployment.branch,
      );
      uploadedFiles = files.length;
      providerDeployment = await createDirectUploadPagesDeployment(
        accessToken,
        project.provider_account_id,
        project.provider_project_name,
        { branch: deployment.branch, files },
      );
    } else {
      providerDeployment = await createPagesDeployment(
        accessToken,
        project.provider_account_id,
        project.provider_project_name,
        {
          branch: deployment.branch,
          commitSha: deployment.commit_sha,
          commitMessage: deployment.commit_message,
        },
      );
    }
    const upstreamId = providerDeploymentId(providerDeployment);
    if (!upstreamId) throw new Error("AfuCloud did not return a deployment identifier");

    const status = normalizedPagesStatus(providerDeployment);
    const finished = status === "ready" || status === "failed";
    await finish({
      status,
      provider_deployment_id: upstreamId,
      deployment_url: providerDeployment.url ?? null,
      preview_url: deployment.environment === "preview" ? providerDeployment.url ?? null : null,
      error_code: status === "failed" ? "provider_build_failed" : null,
      error_message: status === "failed"
        ? directUpload
          ? "AfuCloud could not publish the uploaded site. Check that the repository contains an index.html."
          : "AfuCloud could not build this site. Check the build settings and try again."
        : null,
      completed_at: finished ? new Date().toISOString() : null,
    });
    await db.insertHostingDeploymentLogs([
      deploymentLog(
        deployment.id,
        0,
        "provider",
        directUpload
          ? `AfuCloud uploaded ${uploadedFiles} file${uploadedFiles === 1 ? "" : "s"} for the ${deployment.environment} deployment.`
          : `AfuCloud accepted the ${deployment.environment} deployment.`,
      ),
    ]).catch(() => {});
  } catch (error) {
    const failure = providerFailure(error);
    // The stored message is deliberately generic, so the underlying cause is
    // logged here; without it a rejected deployment cannot be diagnosed.
    console.error(
      `[hosting] deployment ${deployment.id} (${deployment.environment}) failed: ${failure.code}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    const willRetry = failure.retryable && deployment.attempts < deployment.max_attempts;
    const retryDelayMs = Math.min(5 * 60_000, 15_000 * 2 ** Math.max(0, deployment.attempts - 1));
    await finish({
      status: willRetry ? "queued" : "failed",
      available_at: willRetry ? new Date(Date.now() + retryDelayMs).toISOString() : deployment.available_at,
      error_code: failure.code,
      error_message: failure.message,
      completed_at: willRetry ? null : new Date().toISOString(),
    });
    if (!willRetry) {
      await db.insertHostingDeploymentLogs([
        {
          ...deploymentLog(deployment.id, 0, "provider", failure.message),
          level: "error",
        },
      ]).catch(() => {});
    }
  }
}

/** How long an AfuCloud build may run before it is treated as lost. */
const AFUCLOUD_BUILD_TIMEOUT_MS = 20 * 60_000;

export async function synchronizeProviderDeployment(env: Env, db: DbClient, deployment: any): Promise<void> {
  if (deployment.status !== "deploying") return;
  if (!deployment.provider_deployment_id) {
    // A direct-upload build has no provider deployment to poll: the runner
    // reports through the callback. A build that has reported a URL is waiting
    // for the site's AfuCloud address to answer, which is re-checked here.
    if (deployment.deployment_url) {
      await finalizeRunnerDeployment(env, db, deployment.id, deployment.organization_id);
      return;
    }
    // If the runner stopped mid-build nothing would ever report, so the
    // deployment is failed after the build window instead of staying in flight
    // forever.
    const startedAt = Date.parse(deployment.started_at ?? deployment.updated_at ?? "");
    if (Number.isFinite(startedAt) && Date.now() - startedAt > AFUCLOUD_BUILD_TIMEOUT_MS) {
      await db.updateHostingDeployment(deployment.id, deployment.organization_id, {
        status: "failed",
        error_code: "build_timed_out",
        error_message: "AfuCloud could not finish building this site in time. Try again.",
        completed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        locked_at: null,
        lease_token_hash: null,
      }).catch(() => {});
    }
    return;
  }
  const project = await db.getHostingProject(deployment.project_id, deployment.organization_id);
  if (
    !project ||
    project.provider !== "cloudflare_pages" ||
    !project.provider_account_id ||
    !project.provider_project_name
  ) return;

  try {
    const accessToken = getCloudflarePlatformAccessToken(env);
    const providerDeployment = await getPagesDeployment(
      accessToken,
      project.provider_account_id,
      project.provider_project_name,
      deployment.provider_deployment_id,
    );
    const providerStatus = normalizedPagesStatus(providerDeployment);
    if (providerStatus === "deploying") return;

    // The provider reports a successful build even when it published nothing,
    // and the dashboard previews the platform hostname, which only serves the
    // production deployment. The deployment only counts as ready once the URLs
    // the customer loads actually answer.
    const platformUrl = platformSiteUrlFor(env, project);
    let status = providerStatus;
    let errorCode = providerStatus === "failed" ? "provider_build_failed" : null;
    let errorMessage = providerStatus === "failed"
      ? "AfuCloud could not build this site. Check the build settings and try again."
      : null;
    if (providerStatus === "ready") {
      const verdict = await verifyPreview({
        deploymentUrl: providerDeployment.url ?? deployment.deployment_url ?? null,
        platformUrl,
        isProduction: isProductionDeployment(providerDeployment, project.production_branch),
        readyAt: deploymentReadyAt(providerDeployment, deployment),
      });
      // A hostname needs a moment to start answering after it is attached, so a
      // deployment that does not answer yet stays in flight and is re-checked.
      if (verdict === "waiting") return;
      if (verdict === "unavailable") {
        status = "failed";
        errorCode = "preview_unavailable";
        errorMessage = previewUnavailableMessage(platformUrl);
      }
    }
    await db.updateHostingDeployment(deployment.id, deployment.organization_id, {
      status,
      deployment_url: providerDeployment.url ?? deployment.deployment_url,
      preview_url: deployment.environment === "preview"
        ? providerDeployment.url ?? deployment.preview_url
        : deployment.preview_url,
      error_code: errorCode,
      error_message: errorMessage,
      completed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      locked_at: null,
      lease_token_hash: null,
    });
    if (errorCode === "preview_unavailable" && errorMessage) {
      await db.insertHostingDeploymentLogs([
        { ...deploymentLog(deployment.id, 0, "provider", errorMessage), level: "error" },
      ]).catch(() => {});
    }
  } catch {
    // Provider polling is best-effort; the next scheduled pass will retry.
  }
}

/**
 * A finished AfuCloud build is not a live site yet: Cloudflare still has to
 * assign the site's AfuCloud address, and that address is the preview the
 * customer is offered. The deployment only becomes ready once the address
 * answers, so nobody is handed a link that does not load yet.
 */
/**
 * A freshly attached hostname needs a moment before it answers, so the first
 * check after a build often finds the site still starting. Retrying here keeps
 * the common case finishing seconds after the build instead of waiting for the
 * scheduled pass, which runs every five minutes and not at all in local dev.
 */
const FINALIZE_RETRY_DELAYS_MS = [3_000, 6_000];

async function verifyPreviewUntilSettled(
  input: Parameters<typeof verifyPreview>[0],
  retryDelaysMs: number[],
): Promise<Awaited<ReturnType<typeof verifyPreview>>> {
  let verdict = await verifyPreview(input);
  for (const delay of retryDelaysMs) {
    if (verdict !== "waiting") break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    verdict = await verifyPreview(input);
  }
  return verdict;
}

export async function finalizeRunnerDeployment(
  env: Env,
  db: DbClient,
  deploymentId: string,
  organizationId: string,
  options: { retryDelaysMs?: number[] } = {},
): Promise<void> {
  const deployment = await db.getHostingDeployment(deploymentId, organizationId);
  if (!deployment || deployment.status !== "deploying") return;
  const project = await db.getHostingProject(deployment.project_id, organizationId);
  if (project?.provider === "vps") {
    // The runner on AfuCloud's own server only reports a URL once the container
    // answers behind Caddy, so there is no provider hostname left to wait for.
    const url = typeof deployment.deployment_url === "string" && deployment.deployment_url
      ? deployment.deployment_url
      : null;
    if (!url) return;
    await db.updateHostingDeployment(deploymentId, organizationId, {
      status: "ready",
      deployment_url: url,
      preview_url: url,
      error_code: null,
      error_message: null,
      completed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    return;
  }
  if (!project || !project.provider_account_id || !project.provider_project_name) return;

  const platformUrl = platformSiteUrlFor(env, project);
  const accessToken = getCloudflarePlatformAccessToken(env);
  // Only the production deployment is served on the site's own address: a
  // preview build runs on its own Worker, so it never takes over the site or a
  // custom domain pointed at it.
  const isProduction = deployment.environment === "production";
  try {
    if (!isProduction) {
      // A preview deployment has no site address to attach.
    } else if (project.runtime === "worker") {
      // A site switched from static still has its address attached to the old
      // Pages project, and Cloudflare refuses a hostname that is already taken.
      await releasePlatformHostnameFromPages(
        accessToken,
        env,
        project.provider_account_id,
        project.provider_project_name,
        project.platform_hostname,
      ).catch(() => {});
      await ensureWorkerPlatformHostname(
        accessToken,
        env,
        project.provider_account_id,
        project.provider_project_name,
        project.platform_hostname,
      );
    } else {
      await ensurePlatformHostingTarget(
        accessToken,
        env,
        project.provider_account_id,
        project.provider_project_name,
        project.platform_hostname,
      );
    }
  } catch {
    // The provider address keeps the site reachable while its AfuCloud address
    // is assigned, so a failure here is retried by the next scheduled pass.
  }

  const verdict = await verifyPreviewUntilSettled(
    {
      deploymentUrl: deployment.deployment_url ?? null,
      platformUrl,
      isProduction,
      readyAt: deploymentReadyAt({}, deployment),
    },
    options.retryDelaysMs ?? FINALIZE_RETRY_DELAYS_MS,
  );
  // A hostname needs a moment to answer after Cloudflare assigns it, so the
  // deployment stays in flight and is checked again.
  if (verdict === "waiting") return;

  const now = new Date().toISOString();
  // A preview keeps the address its own Worker answers on; production is served
  // on the site's AfuCloud address.
  const readyUrl = isProduction ? platformUrl : (deployment.deployment_url ?? platformUrl);
  const failure = verdict === "unavailable" ? previewUnavailableMessage(readyUrl) : null;
  await db.updateHostingDeployment(deployment.id, organizationId, {
    status: failure ? "failed" : "ready",
    deployment_url: failure ? deployment.deployment_url : readyUrl,
    ...(isProduction ? {} : { preview_url: failure ? null : readyUrl }),
    error_code: failure ? "preview_unavailable" : null,
    error_message: failure,
    completed_at: now,
    updated_at: now,
    locked_at: null,
    lease_token_hash: null,
  });
}

export async function runScheduledHostingJobs(env: Env, db: DbClient): Promise<void> {
  await db.recoverStaleHostingDeployments().catch(() => 0);

  const active = await db.getActiveHostingDeployments(100).catch(() => []);
  const queued = active
    .filter(item => item.status === "queued" && Date.parse(item.available_at) <= Date.now())
    .slice(0, 3);
  const deploying = active.filter(item => item.status === "deploying").slice(0, 8);
  await Promise.all([
    ...queued.map(item => processHostingDeploymentById(env, db, item.id)),
    ...deploying.map(item => synchronizeProviderDeployment(env, db, item)),
  ]);
}
