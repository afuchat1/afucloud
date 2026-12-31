import { CloudflareRequestError } from "@workspace/cloudflare-integration";

/**
 * Turns a failed Cloudflare or hosting call into the status and message an
 * AfuCloud caller sees. Kept free of relative imports so it can be unit tested
 * on its own.
 */

/** Message used when Cloudflare fails a request without explaining why. */
export const PAGES_REQUEST_FAILED = "AfuCloud hosting could not complete the request";

/**
 * Cloudflare codes for a Cloudflare account that is not linked to the GitHub App
 * installation owning the repository, or whose GitHub authorization is missing.
 * Cloudflare only creates that link from its own dashboard, so no API retry,
 * token refresh or OAuth reconnect from AfuCloud can resolve them.
 * https://developers.cloudflare.com/pages/configuration/git-integration/troubleshooting/
 */
export const CLOUDFLARE_GITHUB_LINK_ERROR_CODES = new Set(["8000010", "8000011", "8000124"]);

/**
 * Shown to the customer when the hosting provider has not linked the repository
 * for building. The provider only creates that link from its own dashboard, so
 * the customer is never sent there: AfuCloud owns finishing this connection.
 */
export const CLOUDFLARE_GITHUB_LINK_MESSAGE =
  "AfuCloud could not prepare this repository for hosting yet. Try another repository, or contact AfuCloud support and we will finish connecting it for you.";

/**
 * Shown when AfuCloud's own hosting credentials are missing from the running
 * API. The provider reports that as a 5xx, which used to read as a temporary
 * outage and left the customer retrying something that can never succeed.
 */
export const HOSTING_NOT_CONFIGURED_MESSAGE =
  "AfuCloud hosting is not set up on this platform yet. Contact AfuCloud support and we will finish the setup for you.";

/** Matches the "… is not configured" errors AfuCloud's own helpers throw. */
const CONFIGURATION_ERROR_PATTERN = /not configured/i;

export function isGitHubLinkError(error: unknown): boolean {
  return (
    error instanceof CloudflareRequestError &&
    typeof error.code === "string" &&
    CLOUDFLARE_GITHUB_LINK_ERROR_CODES.has(error.code)
  );
}

/**
 * Builds the error for a failed Cloudflare response, keeping Cloudflare's own
 * code and explanation so callers can tell a missing GitHub link apart from a
 * missing permission.
 */
export function cloudflareResponseError(
  status: number,
  errors?: Array<{ code?: number; message?: string }>,
): CloudflareRequestError {
  const providerError = errors?.find(error => error.message);
  return new CloudflareRequestError(
    providerError?.message || PAGES_REQUEST_FAILED,
    status || 502,
    providerError?.code === undefined ? undefined : String(providerError.code),
    status,
  );
}

export function requestError(error: unknown): { status: number; message: string } {
  if (error instanceof CloudflareRequestError) {
    // The provider's own wording names its products, so it stays in the logs and
    // never reaches a customer: AfuCloud is the only hosting brand they see.
    console.error("[hosting] provider rejected the request", error.code ?? "-", error.status, error.message);
    // Checked before the status mapping: the provider reports a missing GitHub
    // link as a 403, which reconnecting can never fix.
    if (isGitHubLinkError(error)) {
      return { status: 409, message: CLOUDFLARE_GITHUB_LINK_MESSAGE };
    }
    // Checked before the status mapping too: a missing platform credential is
    // reported as a 5xx by the provider, but retrying can never fix it.
    if (CONFIGURATION_ERROR_PATTERN.test(error.message)) {
      return { status: 503, message: HOSTING_NOT_CONFIGURED_MESSAGE };
    }
    // The provider only attaches a hostname whose DNS record it owns, and says
    // so in its own words; the customer is told what to change instead.
    if (/externally managed DNS records/i.test(error.message)) {
      return {
        status: 409,
        message:
          "This domain already has DNS records AfuCloud does not manage. Remove or update them, then add the domain again.",
      };
    }
    if (error.status === 401 || error.status === 403) {
      return {
        status: 502,
        message: "AfuCloud hosting could not publish this site. Try again shortly, or contact AfuCloud support.",
      };
    }
    if (error.status === 404) {
      return {
        status: 409,
        message: "The site or its GitHub connection was not found. Reconnect the repository and try again.",
      };
    }
    if (error.status === 429 || error.status >= 500) {
      return { status: 502, message: "AfuCloud hosting is temporarily unavailable. Try again shortly." };
    }
    return {
      status: 422,
      message: "AfuCloud hosting rejected the request. Check the repository authorization and project settings.",
    };
  }
  const message = error instanceof Error ? error.message : "";
  if (message.includes("not configured")) return { status: 503, message };
  if (message.startsWith("GitHub")) return { status: 502, message };
  return { status: 502, message: "A hosting provider could not complete the request. Try again shortly." };
}
