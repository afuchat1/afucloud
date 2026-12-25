import type { DbClient, Env } from "../types";
import { createGitHubInstallationToken } from "@workspace/hosting-core";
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
}

export function buildRunnerUrl(env: Env): string | null {
  const value = env.BUILD_RUNNER_URL;
  return typeof value === "string" && value.trim() ? value.trim() : null;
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
  };
}

export async function dispatchSiteBuild(
  env: Env,
  db: DbClient,
  input: { deployment: any; project: any; installation: any },
  deps?: BuildDispatchDeps,
): Promise<{ dispatched: boolean }> {
  const runnerUrl = buildRunnerUrl(env);
  const callbackUrl = buildCallbackUrl(env);
  const runnerToken = env.BUILD_RUNNER_TOKEN;
  if (!runnerUrl || !runnerToken || !callbackUrl) return { dispatched: false };

  const resolved = deps ?? defaultDeps(env, db);
  const [gitToken, providerToken] = await Promise.all([
    resolved.getGitToken(input.installation.installation_id),
    resolved.getProviderToken(input.project.organization_id),
  ]);
  const body = {
    deploymentId: input.deployment.id,
    organizationId: input.deployment.organization_id,
    accountId: input.project.provider_account_id,
    projectName: input.project.provider_project_name,
    repositoryFullName: input.project.repository_full_name,
    commitSha: input.deployment.commit_sha,
    branch: input.deployment.branch,
    commitMessage: input.deployment.commit_message ?? null,
    rootDirectory: input.project.root_directory ?? ".",
    // A Worker site is built and deployed as a Cloudflare Worker instead of
    // being uploaded to Pages, so the runner needs the runtime it is targeting.
    runtime: input.project.runtime ?? "static",
    framework: input.project.framework ?? "auto",
    installCommand: input.project.install_command ?? null,
    buildCommand: input.project.build_command ?? null,
    outputDirectory: input.project.output_directory ?? null,
    gitToken,
    providerToken,
    callbackUrl,
    callbackToken: env.BUILD_RUNNER_TOKEN,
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
    const rejected = new Error(`The AfuCloud build runner rejected the build request`);
    (rejected as { status?: number }).status = response.status;
    throw rejected;
  }
  return { dispatched: true };
}
