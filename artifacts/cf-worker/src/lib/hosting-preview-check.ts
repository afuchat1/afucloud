/**
 * A finished build is not a live site. Cloudflare Pages reports the build and
 * deploy stages as successful even when the published output holds no
 * `index.html`, and the dashboard previews the site's platform hostname, which
 * only ever serves the production deployment. These helpers decide whether a
 * deployment's URLs actually answer, so a deployment is never marked ready
 * while its preview shows nothing.
 */

/**
 * How long a finished build may take before its preview must answer. Longer
 * than the scheduled job's five-minute pass, so a slow hostname always gets a
 * second check before its deployment is reported as not serving.
 */
export const PREVIEW_VERIFY_WINDOW_MS = 10 * 60_000;

/**
 * Whether a URL answers with a page. `null` means it could not be reached from
 * the Worker at all, which is not proof that the site is down.
 */
export async function urlServesPage(url: string): Promise<boolean | null> {
  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
      headers: { "cache-control": "no-cache" },
    });
    return response.status >= 200 && response.status < 400;
  } catch {
    return null;
  }
}

/** Whether the provider built this deployment as the project's production one. */
export function isProductionDeployment(
  deployment: {
    environment?: string;
    deployment_trigger?: { metadata?: { branch?: string } };
  },
  productionBranch: string | null | undefined,
): boolean {
  if (deployment.environment === "production") return true;
  const branch = deployment.deployment_trigger?.metadata?.branch ?? "";
  return Boolean(productionBranch) && branch === productionBranch;
}

/** When the provider finished deploying, used to bound the verification wait. */
export function deploymentReadyAt(
  deployment: { latest_stage?: { ended_on?: string } },
  fallback: { started_at?: string | null; created_at?: string | null },
): number {
  for (const value of [deployment.latest_stage?.ended_on, fallback.started_at, fallback.created_at]) {
    const parsed = value ? Date.parse(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

/**
 * Whether the deployment's own URL, and the platform hostname the dashboard
 * previews, answer with a page. A preview-branch deployment is never served on
 * the platform hostname, so only its own URL is checked.
 */
export async function deploymentPreviewServes(input: {
  deploymentUrl: string | null;
  platformUrl: string;
  isProduction: boolean;
}): Promise<boolean> {
  if (!input.deploymentUrl) return false;
  if ((await urlServesPage(input.deploymentUrl)) !== true) return false;
  if (!input.isProduction) return true;
  // `null` means the platform hostname could not be reached from the Worker;
  // that is not proof the preview is down, so it does not fail the deployment.
  return (await urlServesPage(input.platformUrl)) !== false;
}

/** Whether a freshly attached hostname may still be starting to answer. */
export function previewStillPropagating(readyAt: number, now: number = Date.now()): boolean {
  return now - readyAt < PREVIEW_VERIFY_WINDOW_MS;
}

/**
 * The verdict for a finished build: `serving` when the URLs answer, `waiting`
 * while a new hostname propagates, `unavailable` once it never answered.
 */
export async function verifyPreview(input: {
  deploymentUrl: string | null;
  platformUrl: string;
  isProduction: boolean;
  readyAt: number;
  now?: number;
}): Promise<"serving" | "waiting" | "unavailable"> {
  if (await deploymentPreviewServes(input)) return "serving";
  return previewStillPropagating(input.readyAt, input.now) ? "waiting" : "unavailable";
}

/** Shown when the build finished but the site never started answering. */
export function previewUnavailableMessage(platformUrl: string): string {
  return `The build finished but ${platformUrl} does not serve a page. Check that the build publishes an index.html in its output folder and that the deployment runs on the production branch.`;
}
