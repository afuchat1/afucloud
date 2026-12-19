// Keeps every stored Cloudflare authorization alive.
//
// Cloudflare access tokens last 15 minutes, and the refresh token only slides
// forward while it is being used. Without this job a connection that sits idle
// for a while silently dies while the dashboard still shows it as connected.
// The Worker's five-minute cron renews every connection that is within the
// refresh margin, so a connected account stays connected.

import {
  CLOUDFLARE_TOKEN_REFRESH_MARGIN_MS,
  decryptToken,
  encryptToken,
  isCloudflareOAuthConfigured,
  refreshCloudflareToken,
  type OAuthEnvironment,
} from "@workspace/cloudflare-integration";
import type { DbClient, Env } from "../types";

export type CloudflareKeepAliveResult = {
  due: number;
  refreshed: number;
  failed: number;
  skipped: boolean;
};

/** Renews each connection whose access token is about to expire. */
export async function runCloudflareTokenKeepAlive(
  env: Env,
  db: DbClient,
): Promise<CloudflareKeepAliveResult> {
  const settings = env as OAuthEnvironment;
  if (!isCloudflareOAuthConfigured(settings)) {
    return { due: 0, refreshed: 0, failed: 0, skipped: true };
  }

  const cutoff = new Date(Date.now() + CLOUDFLARE_TOKEN_REFRESH_MARGIN_MS).toISOString();
  const due = await db.listCloudflareConnectionsDue(cutoff);
  let refreshed = 0;
  let failed = 0;

  for (const connection of due) {
    if (!connection.encrypted_refresh_token) {
      failed += 1;
      continue;
    }
    try {
      const refreshToken = await decryptToken(connection.encrypted_refresh_token, settings);
      const renewed = await refreshCloudflareToken(refreshToken, settings);
      const values = {
        encrypted_access_token: await encryptToken(renewed.access_token, settings),
        encrypted_refresh_token: await encryptToken(renewed.refresh_token ?? refreshToken, settings),
        access_expires_at: new Date(Date.now() + renewed.expires_in * 1000).toISOString(),
        updated_at: new Date().toISOString(),
      };
      if (connection.organization_id) {
        await db.updateOrganizationCloudflareConnection(connection.organization_id, values);
      } else if (connection.user_id) {
        await db.updateCloudflareConnection(connection.user_id, values);
      } else {
        failed += 1;
        continue;
      }
      refreshed += 1;
    } catch (error) {
      failed += 1;
      console.error(
        "[AfuCloud Cloudflare] keep-alive refresh failed:",
        error instanceof Error ? error.message : error,
      );
    }
  }

  return { due: due.length, refreshed, failed, skipped: false };
}
