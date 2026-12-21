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

export const CLOUDFLARE_GITHUB_LINK_MESSAGE =
  "This Cloudflare account is not linked to GitHub yet. Open Workers & Pages in the Cloudflare dashboard, connect the GitHub account that owns this repository once, then create the site again. Cloudflare only allows that link from its dashboard.";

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
    // Checked before the status mapping: Cloudflare reports a missing GitHub
    // link as a 403, which reconnecting Cloudflare can never fix.
    if (isGitHubLinkError(error)) {
      return { status: 409, message: CLOUDFLARE_GITHUB_LINK_MESSAGE };
    }
    if (error.status === 401 || error.status === 403) {
      return {
        status: 409,
        message: "The connected account needs hosting permissions. Reconnect Cloudflare and approve hosting access.",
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
      // Show Cloudflare's own explanation when it gave one, so a rejected
      // project creation is diagnosable instead of a generic failure.
      message: error.message === PAGES_REQUEST_FAILED
        ? "AfuCloud hosting rejected the request. Check the selected account, repository authorization, and project settings."
        : error.message,
    };
  }
  const message = error instanceof Error ? error.message : "";
  if (message.includes("not configured")) return { status: 503, message };
  if (message.includes("Connect a Cloudflare account")) return { status: 409, message };
  if (message.startsWith("GitHub")) return { status: 502, message };
  return { status: 502, message: "A hosting provider could not complete the request. Try again shortly." };
}
