import assert from "node:assert/strict";
import test from "node:test";
import { encryptToken, decryptToken, CloudflareRequestError } from "@workspace/cloudflare-integration";
import { getCloudflareUserAccessToken } from "../src/lib/cloudflare-account-token.ts";

const key = Buffer.alloc(32, 7).toString("base64url");

const env = {
  CLOUDFLARE_OAUTH_CLIENT_ID: "client-id",
  CLOUDFLARE_OAUTH_CLIENT_SECRET: "client-secret",
  CLOUDFLARE_OAUTH_REDIRECT_URI: "https://api.example.com/v1/cloudflare/callback",
  CLOUDFLARE_OAUTH_STATE_SECRET: "state-secret",
  CLOUDFLARE_TOKEN_ENCRYPTION_KEY: key,
};

function fakeDb(connection) {
  const updates = [];
  return {
    updates,
    async getCloudflareConnection() {
      return connection;
    },
    async updateCloudflareConnection(userId, values) {
      updates.push({ userId, values });
    },
  };
}

function tokenEndpoint(status, body) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: String(init?.body ?? "") });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

async function connectionRow({ refreshToken = "refresh-1", expiresAt, accessToken = "access-1" }) {
  return {
    user_id: "user-1",
    organization_id: null,
    encrypted_access_token: await encryptToken(accessToken, env),
    encrypted_refresh_token: await encryptToken(refreshToken, env),
    access_expires_at: expiresAt,
    scopes: ["zone.read", "offline_access"],
  };
}

test("A due connection is renewed and the rotated refresh token is stored", async () => {
  const db = fakeDb(await connectionRow({ expiresAt: new Date(Date.now() - 60_000).toISOString() }));
  const stub = tokenEndpoint(200, {
    access_token: "access-2",
    refresh_token: "refresh-2",
    expires_in: 3600,
    scope: "zone.read offline_access",
  });
  try {
    const token = await getCloudflareUserAccessToken(db, "user-1", env);
    assert.equal(token, "access-2");
    assert.equal(db.updates.length, 1);
    assert.equal(db.updates[0].userId, "user-1");
    assert.equal(await decryptToken(db.updates[0].values.encrypted_refresh_token, env), "refresh-2");
    const storedExpiry = Date.parse(db.updates[0].values.access_expires_at);
    assert.ok(storedExpiry - Date.now() > 50 * 60_000);
  } finally {
    stub.restore();
  }
});

test("A lost refresh race uses the token another refresh already stored", async () => {
  // This request read a due row, but the cron rotated it before this exchange.
  const stale = await connectionRow({ expiresAt: new Date(Date.now() - 60_000).toISOString() });
  const rotated = await connectionRow({
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    accessToken: "access-rotated",
  });
  const db = fakeDb(stale);
  let reads = 0;
  db.getCloudflareConnection = async () => (reads++ === 0 ? stale : rotated);
  const stub = tokenEndpoint(400, { error: "invalid_grant" });
  try {
    const token = await getCloudflareUserAccessToken(db, "user-1", env);
    assert.equal(token, "access-rotated");
    assert.equal(db.updates.length, 0);
  } finally {
    stub.restore();
  }
});

test("A connection whose refresh token is dead reports that a reconnect is needed", async () => {
  const stale = await connectionRow({ expiresAt: new Date(Date.now() - 60_000).toISOString() });
  const db = fakeDb(stale);
  const stub = tokenEndpoint(400, { error: "invalid_grant" });
  try {
    await assert.rejects(
      () => getCloudflareUserAccessToken(db, "user-1", env),
      (error) => error instanceof CloudflareRequestError && error.status === 401,
    );
    assert.equal(db.updates.length, 0);
  } finally {
    stub.restore();
  }
});

test("A live access token is used without calling Cloudflare", async () => {
  const db = fakeDb(await connectionRow({ expiresAt: new Date(Date.now() + 60 * 60_000).toISOString() }));
  const stub = tokenEndpoint(200, {});
  try {
    const token = await getCloudflareUserAccessToken(db, "user-1", env);
    assert.equal(token, "access-1");
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});
