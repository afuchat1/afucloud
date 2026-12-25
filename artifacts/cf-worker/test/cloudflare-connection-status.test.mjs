import assert from "node:assert/strict";
import test from "node:test";
import { encryptToken } from "@workspace/cloudflare-integration";
import { describeCloudflareConnection } from "../src/lib/cloudflare-account-token.ts";

const key = Buffer.alloc(32, 7).toString("base64url");
const MINUTE = 60_000;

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

async function connectionRow({ expiresInMs, refreshToken = "refresh-1" }) {
  return {
    user_id: "user-1",
    organization_id: null,
    encrypted_access_token: await encryptToken("access-1", env),
    encrypted_refresh_token: refreshToken ? await encryptToken(refreshToken, env) : null,
    access_expires_at: new Date(Date.now() + expiresInMs).toISOString(),
    scopes: ["zone.read", "offline_access"],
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

test("No stored connection is neither connected nor in need of a reconnect", async () => {
  const report = await describeCloudflareConnection(fakeDb(null), "user-1", env);
  assert.deepEqual(report, { connected: false, needsReconnect: false, expiresAt: null, scopes: [] });
});

test("A token outside the refresh margin is reported as connected without a refresh", async () => {
  const db = fakeDb(await connectionRow({ expiresInMs: 10 * MINUTE }));
  const stub = tokenEndpoint(200, {});
  try {
    const report = await describeCloudflareConnection(db, "user-1", env);
    assert.equal(report.connected, true);
    assert.equal(report.needsReconnect, false);
    assert.equal(stub.calls.length, 0);
    assert.equal(db.updates.length, 0);
  } finally {
    stub.restore();
  }
});

test("A token inside the refresh margin is renewed before the connection is reported", async () => {
  const db = fakeDb(await connectionRow({ expiresInMs: 2 * MINUTE }));
  const stub = tokenEndpoint(200, {
    access_token: "access-2",
    refresh_token: "refresh-2",
    expires_in: 900,
  });
  try {
    const report = await describeCloudflareConnection(db, "user-1", env);
    assert.equal(report.connected, true);
    assert.equal(report.needsReconnect, false);
    assert.equal(stub.calls.length, 1);
    assert.match(stub.calls[0].body, /grant_type=refresh_token/);
    assert.equal(db.updates.length, 1);
  } finally {
    stub.restore();
  }
});

test("A stale connection whose refresh is rejected needs a reconnect instead of connected", async () => {
  const row = await connectionRow({ expiresInMs: -MINUTE });
  const db = fakeDb(row);
  const stub = tokenEndpoint(400, { error: "invalid_grant" });
  try {
    const report = await describeCloudflareConnection(db, "user-1", env);
    assert.equal(report.connected, false);
    assert.equal(report.needsReconnect, true);
    assert.equal(report.expiresAt, row.access_expires_at);
    assert.deepEqual(report.scopes, ["zone.read", "offline_access"]);
  } finally {
    stub.restore();
  }
});

test("An expired connection with no refresh token needs a reconnect", async () => {
  const db = fakeDb(await connectionRow({ expiresInMs: -MINUTE, refreshToken: null }));
  const report = await describeCloudflareConnection(db, "user-1", env);
  assert.equal(report.connected, false);
  assert.equal(report.needsReconnect, true);
});
