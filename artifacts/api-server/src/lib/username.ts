/**
 * Afu usernames are shared by every Afu product, so they follow the same rules
 * wherever they are created or changed. Keep this in step with the Worker copy
 * in `artifacts/cf-worker/src/lib/username.ts`: both APIs write the same
 * `accounts.profiles` row.
 *
 * A username the platform creates carries the prefix of the platform that
 * signed the account up — AfuCloud issues `cloud_user_011` — which is how an
 * account shows where it came from. That prefix stays reserved for the
 * platform, so a person cannot pass their own name off as an AfuCloud
 * identifier. Everything else is theirs to choose.
 */
export const AFUCLOUD_USERNAME_PREFIX = "cloud_user_";

/** Lowercase letters, numbers and underscores; 3–30 characters, starting with a letter. */
export const USERNAME_PATTERN = /^[a-z][a-z0-9_]{2,29}$/;

/** Random number zero-padded to at least three digits: cloud_user_011. */
export function generatePlatformUsername(random: () => number = Math.random): string {
  const value = 1 + Math.floor(random() * 999999);
  return `${AFUCLOUD_USERNAME_PREFIX}${String(value).padStart(3, "0")}`;
}

/** Trims and lowercases a submitted username; null when it is not text. */
export function normalizeUsername(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const username = value.trim().toLowerCase();
  return username ? username : null;
}

/** The message to show for a username a person chose, or null when it is fine. */
export function usernameError(username: string): string | null {
  if (!USERNAME_PATTERN.test(username)) {
    return "Username must be 3–30 characters: lowercase letters, numbers and underscores, starting with a letter.";
  }
  if (username.startsWith(AFUCLOUD_USERNAME_PREFIX)) {
    return "Usernames starting with cloud_user_ are reserved for AfuCloud-generated identifiers.";
  }
  return null;
}
