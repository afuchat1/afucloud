import assert from "node:assert/strict";
import test from "node:test";
import { encryptToken, decryptToken } from "@workspace/cloudflare-integration";
import { runCloudflareTokenKeepAlive } from "../src/lib/cloudflare-keepalive.ts";

const key = Buffer.alloc(32, 7).toString("base64url");

const env = {
  CLOUDFLARE_OAUTH_CLIENT_ID: "client-id",
  CLOUDFLARE_OAUTH_CLIENT_SECRET: "client-secret",
  CLOUDFLARE_OAUTH_REDIRECT_URI: "https://api.example.com/v1/cloudflare/callback",
  CLOUDFLARE_OAUTH_STATE_SECRET: "state-secret",
  CLOUDFLARE_TOKEN_ENCRYPTION_KEY: key,
};

function fakeDb(due) {
  const updates = { user: [], organization: [] };
  return {
    updates,
    async listCloudflareConnectionsDue() {
      return due;
    },
    async updateCloudflareConnection(userId, values) {
      updates.user.push({ userId, values });
    },
    async updateOrganizationCloudflareConnection(organizationId, values) {
      updates.organization.push({ organizationId, values });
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

test("A connection close to expiry is renewed and its rotated refresh token is stored", async () => {
  const db = fakeDb([
    {
      user_id: "user-1",
      organization_id: null,
      encrypted_refresh_token: await encryptToken("refresh-1", env),
      access_expires_at: new Date(Date.now() - 60_000).toISOString(),
    },
  ]);
  const stub = tokenEndpoint(200, {
    access_token: "access-2",
    refresh_token: "refresh-2",
    expires_in: 900,
    scope: "zone.read offline_access",
  });

  try {
    const result = await runCloudflareTokenKeepAlive(env, db);
    assert.equal(result.refreshed, 1);
    assert.equal(result.failed, 0);
    assert.equal(stub.calls.length, 1);
    assert.match(stub.calls[0].body, /grant_type=refresh_token/);
    assert.match(stub.calls[0].body, /refresh_token=refresh-1/);

    const [update] = db.updates.user;
    assert.equal(update.userId, "user-1");
    assert.equal(await decryptToken(update.values.encrypted_refresh_token, env), "refresh-2");
    assert.equal(await decryptToken(update.values.encrypted_access_token, env), "access-2");
    assert.ok(Date.parse(update.values.access_expires_at) > Date.now() + 600_000);
  } finally {
    stub.restore();
  }
});

test("A tenant connection is renewed on its organization row", async () => {
  const db = fakeDb([
    {
      user_id: "user-1",
      organization_id: "org-1",
      encrypted_refresh_token: await encryptToken("refresh-1", env),
      access_expires_at: new Date(Date.now() - 60_000).toISOString(),
    },
  ]);
  const stub = tokenEndpoint(200, { access_token: "access-2", expires_in: 900 });

  try {
    const result = await runCloudflareTokenKeepAlive(env, db);
    assert.equal(result.refreshed, 1);
    assert.equal(db.updates.organization.length, 1);
    assert.equal(db.updates.organization[0].organizationId, "org-1");
    assert.equal(db.updates.user.length, 0);
  } finally {
    stub.restore();
  }
});

test("A rejected refresh is reported instead of stopping the sweep", async () => {
  const db = fakeDb([
    {
      user_id: "user-dead",
      organization_id: null,
      encrypted_refresh_token: await encryptToken("refresh-dead", env),
      access_expires_at: new Date(Date.now() - 60_000).toISOString(),
    },
    {
      user_id: "user-live",
      organization_id: null,
      encrypted_refresh_token: await encryptToken("refresh-live", env),
      access_expires_at: new Date(Date.now() - 60_000).toISOString(),
    },
  ]);
  const stub = tokenEndpoint(400, { error: "invalid_grant" });

  try {
    const result = await runCloudflareTokenKeepAlive(env, db);
    assert.equal(result.due, 2);
    assert.equal(result.refreshed, 0);
    assert.equal(result.failed, 2);
  } finally {
    stub.restore();
  }
});

test("A connection without a refresh token is counted as failed and never calls Cloudflare", async () => {
  const db = fakeDb([
    {
      user_id: "user-1",
      organization_id: null,
      encrypted_refresh_token: null,
      access_expires_at: new Date(Date.now() - 60_000).toISOString(),
    },
  ]);
  const stub = tokenEndpoint(200, { access_token: "unused", expires_in: 900 });

  try {
    const result = await runCloudflareTokenKeepAlive(env, db);
    assert.equal(result.failed, 1);
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});

test("Nothing runs when the OAuth client is not configured", async () => {
  const db = fakeDb([
    {
      user_id: "user-1",
      organization_id: null,
      encrypted_refresh_token: null,
      access_expires_at: new Date(Date.now() - 60_000).toISOString(),
    },
  ]);
  const result = await runCloudflareTokenKeepAlive({}, db);
  assert.deepEqual(result, { due: 0, refreshed: 0, failed: 0, skipped: true });
});
