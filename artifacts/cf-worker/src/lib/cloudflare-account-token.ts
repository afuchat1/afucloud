import type { DbClient, Env } from "../types";
import {
  CloudflareRequestError,
  decryptToken,
  encryptToken,
  getEncryptionKeyBytes,
  isCloudflareOAuthConfigured,
  refreshCloudflareToken,
  tokenRefreshDue,
  type CloudflareTokenResponse,
  type OAuthEnvironment,
} from "@workspace/cloudflare-integration";

/**
 * The token and account AfuCloud hosts customer sites with. Every site is built
 * and published inside AfuCloud's own provider account, so a customer only ever
 * connects GitHub and never sees or picks a hosting account.
 */
export function getCloudflarePlatformAccessToken(env: Env): string {
  const token = env.CLOUDFLARE_API_TOKEN;
  if (!token) throw new CloudflareRequestError("AfuCloud hosting is not configured", 503);
  return token;
}

export function cloudflarePlatformAccountId(env: Env): string {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId) throw new CloudflareRequestError("AfuCloud hosting is not configured", 503);
  return accountId;
}

function oauthEnv(env: Env): OAuthEnvironment {
  return env;
}

function oauthConfiguration(env: Env): OAuthEnvironment {
  const settings = oauthEnv(env);
  if (!isCloudflareOAuthConfigured(settings)) {
    throw new CloudflareRequestError("Cloudflare authorization is not configured", 503);
  }
  try {
    getEncryptionKeyBytes(settings);
  } catch {
    throw new CloudflareRequestError("Cloudflare token encryption is not configured correctly", 503);
  }
  return settings;
}

/**
 * The Cloudflare authorization a tenant deploys with. It belongs to the
 * organization, so every member deploys into the same provider account.
 */
export async function getCloudflareOrganizationAccessToken(
  db: DbClient,
  organizationId: string,
  env: Env,
): Promise<string> {
  if (!env.CLOUDFLARE_TOKEN_ENCRYPTION_KEY) {
    throw new CloudflareRequestError("Cloudflare token encryption is not configured", 503);
  }
  const connection = await db.getOrganizationCloudflareConnection(organizationId);
  if (!connection) {
    throw new CloudflareRequestError("Connect a Cloudflare account for this organization first", 401);
  }

  const expiresAt = Date.parse(connection.access_expires_at);
  if (!Number.isFinite(expiresAt)) {
    throw new CloudflareRequestError("Cloudflare connection is invalid. Reconnect Cloudflare.", 401);
  }
  if (tokenRefreshDue(expiresAt)) {
    if (!connection.encrypted_refresh_token) {
      throw new CloudflareRequestError("Cloudflare access expired. Reconnect Cloudflare.", 401);
    }
    const settings = oauthConfiguration(env);
    const refreshToken = await decryptToken(connection.encrypted_refresh_token, settings);
    let refreshed: CloudflareTokenResponse;
    try {
      refreshed = await refreshCloudflareToken(refreshToken, settings);
    } catch {
      // The keep-alive cron or a concurrent request may have rotated the token
      // while this exchange was in flight; use its result instead of reporting
      // a live connection as broken.
      const latest = await db.getOrganizationCloudflareConnection(organizationId);
      const latestExpiry = latest ? Date.parse(latest.access_expires_at) : NaN;
      if (latest && Number.isFinite(latestExpiry) && !tokenRefreshDue(latestExpiry)) {
        return decryptToken(latest.encrypted_access_token, oauthEnv(env));
      }
      throw new CloudflareRequestError("Cloudflare access expired. Reconnect Cloudflare.", 401);
    }
    const nextRefreshToken = refreshed.refresh_token ?? refreshToken;
    await db.updateOrganizationCloudflareConnection(organizationId, {
      encrypted_access_token: await encryptToken(refreshed.access_token, settings),
      encrypted_refresh_token: await encryptToken(nextRefreshToken, settings),
      access_expires_at: new Date(Date.now() + refreshed.expires_in * 1000).toISOString(),
      scopes: refreshed.scope ? refreshed.scope.split(/\s+/).filter(Boolean) : connection.scopes,
      updated_at: new Date().toISOString(),
    });
    return refreshed.access_token;
  }

  return decryptToken(connection.encrypted_access_token, oauthEnv(env));
}

/**
 * What the dashboard renders for a personal Cloudflare connection. A stored row
 * alone does not mean the connection works, so the report is built from a token
 * that was actually resolved.
 */
export type CloudflareConnectionReport = {
  connected: boolean;
  needsReconnect: boolean;
  expiresAt: string | null;
  scopes: string[];
};

/**
 * Reports what actually works, not just whether a row exists. A connection
 * whose token can no longer be renewed is reported as needing a reconnect, so
 * the dashboard never shows a dead connection as connected.
 */
export async function describeCloudflareConnection(
  db: DbClient,
  userId: string,
  env: Env,
): Promise<CloudflareConnectionReport> {
  const connection = await db.getCloudflareConnection(userId);
  if (!connection) {
    return { connected: false, needsReconnect: false, expiresAt: null, scopes: [] };
  }
  const details = {
    expiresAt: connection.access_expires_at ?? null,
    scopes: connection.scopes ?? [],
  };
  try {
    await getCloudflareUserAccessToken(db, userId, env);
    return { connected: true, needsReconnect: false, ...details };
  } catch {
    return { connected: false, needsReconnect: true, ...details };
  }
}

export async function getCloudflareUserAccessToken(
  db: DbClient,
  userId: string,
  env: Env,
): Promise<string> {
  if (!env.CLOUDFLARE_TOKEN_ENCRYPTION_KEY) {
    throw new CloudflareRequestError("Cloudflare token encryption is not configured", 503);
  }
  const connection = await db.getCloudflareConnection(userId);
  if (!connection) throw new CloudflareRequestError("Connect a Cloudflare account first", 401);

  const expiresAt = Date.parse(connection.access_expires_at);
  if (!Number.isFinite(expiresAt)) {
    throw new CloudflareRequestError("Cloudflare connection is invalid. Reconnect Cloudflare.", 401);
  }
  if (tokenRefreshDue(expiresAt)) {
    if (!connection.encrypted_refresh_token) {
      throw new CloudflareRequestError("Cloudflare access expired. Reconnect Cloudflare.", 401);
    }
    const settings = oauthConfiguration(env);
    const refreshToken = await decryptToken(connection.encrypted_refresh_token, settings);
    let refreshed: CloudflareTokenResponse;
    try {
      refreshed = await refreshCloudflareToken(refreshToken, settings);
    } catch {
      // The keep-alive cron or a concurrent request may have rotated the token
      // while this exchange was in flight; use its result instead of reporting
      // a live connection as broken.
      const latest = await db.getCloudflareConnection(userId);
      const latestExpiry = latest ? Date.parse(latest.access_expires_at) : NaN;
      if (latest && Number.isFinite(latestExpiry) && !tokenRefreshDue(latestExpiry)) {
        return decryptToken(latest.encrypted_access_token, oauthEnv(env));
      }
      throw new CloudflareRequestError("Cloudflare access expired. Reconnect Cloudflare.", 401);
    }
    const nextRefreshToken = refreshed.refresh_token ?? refreshToken;
    await db.updateCloudflareConnection(userId, {
      encrypted_access_token: await encryptToken(refreshed.access_token, settings),
      encrypted_refresh_token: await encryptToken(nextRefreshToken, settings),
      access_expires_at: new Date(Date.now() + refreshed.expires_in * 1000).toISOString(),
      scopes: refreshed.scope ? refreshed.scope.split(/\s+/).filter(Boolean) : connection.scopes,
      updated_at: new Date().toISOString(),
    });
    return refreshed.access_token;
  }

  return decryptToken(connection.encrypted_access_token, oauthEnv(env));
}
