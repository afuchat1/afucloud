import type { DbClient, Env } from "../types";
import { createGitHubInstallationToken, decryptHostingSecret } from "@workspace/hosting-core";
// The explicit ".ts" extension lets Node's test runner load this module
// directly; wrangler's bundler accepts it just the same.
// @ts-ignore TypeScript needs allowImportingTsExtensions to accept it.
import { getCloudflarePlatformAccessToken } from "./cloudflare-account-token.ts";

/**
 * Dispatches a site build to the AfuCloud build runner for direct-upload Pages
 * projects: the runner clones the repository, runs the customer's build
 * commands, uploads the output to Cloudflare Pages, and reports the result back
 * to the API through the hosting build callback. Tokens are only ever sent to
 * the runner, never logged.
 */

/** Injectable token getters, so tests can run without GitHub or Cloudflare. */
export interface BuildDispatchDeps {
  getGitToken(installationId: string): Promise<string>;
  getProviderToken(organizationId: string): Promise<string>;
  /**
   * A VPS site runs with its project's own environment variables, so they are
   * decrypted here and handed to the runner that starts the container.
   */
  getEnvVars?(
    projectId: string,
    organizationId: string,
    environment: "production" | "preview",
  ): Promise<Record<string, string>>;
}

/**
 * AfuCloud runs one build service: the runner installed on its own server. A
 * separate BUILD_RUNNER_URL wins when it is set, otherwise the connected
 * server's runner builds Cloudflare projects too, so a connected server is
 * never reported as unavailable.
 */
export function buildRunnerUrl(env: Env): string | null {
  const explicit = typeof env.BUILD_RUNNER_URL === "string" ? env.BUILD_RUNNER_URL.trim() : "";
  if (explicit) return explicit;
  const connected = typeof env.VPS_RUNNER_URL === "string" ? env.VPS_RUNNER_URL.trim() : "";
  return connected || null;
}

/** The runner's shared secret, from the dedicated setting or the connected server's. */
export function buildRunnerToken(env: Env): string | null {
  const explicit = typeof env.BUILD_RUNNER_TOKEN === "string" ? env.BUILD_RUNNER_TOKEN.trim() : "";
  if (explicit) return explicit;
  const connected = typeof env.VPS_RUNNER_TOKEN === "string" ? env.VPS_RUNNER_TOKEN.trim() : "";
  return connected || null;
}

/**
 * Where a project's build runs. Cloudflare projects use the shared Pages and
 * Worker runner; a VPS project uses the runner installed on AfuCloud's own
 * server, which keeps the site running there behind Caddy.
 */
export function runnerTarget(env: Env, provider?: string): { url: string; token: string } | null {
  if (provider === "vps") {
    const url = typeof env.VPS_RUNNER_URL === "string" ? env.VPS_RUNNER_URL.trim() : "";
    const token = typeof env.VPS_RUNNER_TOKEN === "string" ? env.VPS_RUNNER_TOKEN.trim() : "";
    return url && token ? { url, token } : null;
  }
  const url = buildRunnerUrl(env);
  const token = buildRunnerToken(env);
  return url && token ? { url, token } : null;
}

export function buildCallbackUrl(env: Env): string | null {
  const base = env.API_BASE_URL;
  if (typeof base !== "string" || !base.trim()) return null;
  return `${base.trim().replace(/\/+$/, "")}/v1/hosting/builds/callback`;
}

function defaultDeps(env: Env, db: DbClient): BuildDispatchDeps {
  return {
    getGitToken: installationId =>
      createGitHubInstallationToken(env.GITHUB_APP_ID!, env.GITHUB_APP_PRIVATE_KEY!, installationId)
        .then(result => result.token),
    getProviderToken: async () => getCloudflarePlatformAccessToken(env),
    getEnvVars: async (projectId, organizationId, environment) => {
      const stored = await db.getHostingEnvironmentVariables(projectId, organizationId, environment);
      if (!stored.length) return {};
      // Running a site without the values it needs would look like an
      // application crash, so a missing key fails the deployment instead.
      if (!env.HOSTING_ENCRYPTION_KEY) {
        throw new Error("AfuCloud cannot read this site's environment variables: hosting secret encryption is not configured.");
      }
      const entries = await Promise.all(
        stored.map(async item => [
          String(item.name),
          await decryptHostingSecret(item.encrypted_value, env.HOSTING_ENCRYPTION_KEY!),
        ] as const),
      );
      return Object.fromEntries(entries);
    },
  };
}

export async function dispatchSiteBuild(
  env: Env,
  db: DbClient,
  input: { deployment: any; project: any; installation: any },
  deps?: BuildDispatchDeps,
): Promise<{ dispatched: boolean }> {
  const callbackUrl = buildCallbackUrl(env);
  const target = runnerTarget(env, input.project.provider);
  if (!target || !callbackUrl) return { dispatched: false };
  const runnerUrl = target.url;
  const runnerToken = target.token;

  const resolved = deps ?? defaultDeps(env, db);
  const onOwnServer = input.project.provider === "vps";
  const environment = input.deployment.environment === "preview" ? "preview" : "production";
  const [gitToken, providerToken, envVars] = await Promise.all([
    resolved.getGitToken(input.installation.installation_id),
    resolved.getProviderToken(input.project.organization_id),
    // Cloudflare projects get their variables through the Pages project, while
    // a site on AfuCloud's own server receives them with its container.
    onOwnServer && resolved.getEnvVars
      ? resolved.getEnvVars(input.project.id, input.deployment.organization_id, environment)
      : Promise.resolve({}),
  ]);
  // A preview build of a Worker site deploys to its own Worker: the production
  // Worker keeps the site's address and any custom domain pointed at it, so a
  // pull request can never replace what visitors see.
  const previewWorker = input.project.runtime === "worker" && input.deployment.environment === "preview";
  const body = {
    deploymentId: input.deployment.id,
    organizationId: input.deployment.organization_id,
    accountId: input.project.provider_account_id,
    projectName: previewWorker
      ? `${input.project.provider_project_name}-preview`
      : input.project.provider_project_name,
    repositoryFullName: input.project.repository_full_name,
    commitSha: input.deployment.commit_sha,
    branch: input.deployment.branch,
    commitMessage: input.deployment.commit_message ?? null,
    rootDirectory: input.project.root_directory ?? ".",
    // A Worker site is built and deployed as a Cloudflare Worker instead of
    // being uploaded to Pages, so the runner needs the runtime it is targeting.
    runtime: input.project.runtime ?? "static",
    framework: input.project.framework ?? "auto",
    provider: input.project.provider ?? "cloudflare_pages",
    siteDomain: input.project.provider === "vps" ? (env.VPS_SITE_DOMAIN ?? null) : null,
    installCommand: input.project.install_command ?? null,
    buildCommand: input.project.build_command ?? null,
    outputDirectory: input.project.output_directory ?? null,
    runCommand: input.project.run_command ?? null,
    ...(onOwnServer ? { envVars } : {}),
    gitToken,
    providerToken,
    callbackUrl,
    callbackToken: buildRunnerToken(env) ?? undefined,
  };
  let response: Response;
  try {
    response = await fetch(`${runnerUrl}/build`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${runnerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    // An unreachable build service is temporary infrastructure trouble, so the
    // deployment is retried rather than failed as a provider rejection.
    const unreachable = new Error(
      "AfuCloud's build service could not be reached for this deployment. AfuCloud will retry it automatically.",
    );
    (unreachable as { retryable?: boolean }).retryable = true;
    (unreachable as { cause?: unknown }).cause = error;
    throw unreachable;
  }
  if (!response.ok) {
    // A rejected credential is the build service's own configuration, not a
    // hosting permission the customer could approve, so it is reported as
    // infrastructure to retry instead of sending them to reconnect Cloudflare.
    if (response.status === 401 || response.status === 403) {
      const unauthorized = new Error(
        "AfuCloud's build service rejected the build request because its credentials are out of date. AfuCloud will retry this deployment once they are renewed.",
      );
      (unauthorized as { retryable?: boolean }).retryable = true;
      throw unauthorized;
    }
    const rejected = new Error(`The AfuCloud build runner rejected the build request`);
    (rejected as { status?: number }).status = response.status;
    throw rejected;
  }
  return { dispatched: true };
}
