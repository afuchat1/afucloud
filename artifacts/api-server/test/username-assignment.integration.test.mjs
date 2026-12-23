/**
 * Integration tests for the shared Afu username over the real dashboard session
 * HTTP routes: a new AfuCloud signup is issued a `cloud_user_` identifier, and
 * signing in to an account that already exists never assigns or replaces one.
 *
 * These talk to a running API and to the database it uses, so they are opt-in:
 * without AFUCLOUD_TEST_API_URL every test is skipped and `pnpm test` stays a
 * unit run. Each test creates its own account and `after` removes it again,
 * together with the sessions and sign-in history the routes wrote for it.
 *
 *   AFUCLOUD_TEST_API_URL=http://127.0.0.1:8080/api \
 *     pnpm --filter @workspace/api-server run test:integration
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

const API_URL = (process.env.AFUCLOUD_TEST_API_URL ?? "").replace(/\/+$/, "");
const DATABASE = {
  host: process.env.SUPABASE_DB_HOST ?? "",
  port: Number(process.env.SUPABASE_DB_PORT ?? "5432"),
  user: process.env.SUPABASE_DB_USER ?? "",
  password: process.env.SUPABASE_DB_PASSWORD ?? "",
  database: process.env.SUPABASE_DB_NAME ?? "postgres",
};

/**
 * The `pg` driver lives with the database package, which the API server reaches
 * through its bundled build only. The second path is the workspace layout.
 */
async function loadPg() {
  try {
    return (await import("pg")).default;
  } catch {
    return (await import(new URL("../../../lib/db/node_modules/pg/lib/index.js", import.meta.url))).default;
  }
}

const pg = await loadPg().catch(() => null);
const SKIP = !API_URL
  ? "set AFUCLOUD_TEST_API_URL (for example http://127.0.0.1:8080/api) to run these against a live API"
  : !pg || !DATABASE.host || !DATABASE.user || !DATABASE.password
    ? "set SUPABASE_DB_HOST, SUPABASE_DB_USER and SUPABASE_DB_PASSWORD so the test accounts can be created and removed again"
    : false;

const PASSWORD = "Afu-cloud-test-1234";
const CSRF_COOKIE = "afucloud_dashboard_csrf";
const createdUserIds = [];

function uniqueEmail(label) {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/** A browser-like client: keeps the dashboard cookies and sends the CSRF header. */
function createClient() {
  const cookies = new Map();

  async function send(path, { method = "GET", body, csrf = false } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (cookies.size > 0) {
      headers.Cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    }
    if (csrf) {
      const token = cookies.get(CSRF_COOKIE);
      assert.ok(token, "a CSRF token must be requested before a mutating dashboard call");
      headers["x-afu-csrf"] = token;
    }
    const response = await fetch(`${API_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const raw of response.headers.getSetCookie()) {
      const [pair] = raw.split(";");
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (value) cookies.set(name, value);
      else cookies.delete(name);
    }
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, body: json };
  }

  async function csrf() {
    const { status, body } = await send("/v1/dashboard/session/csrf");
    assert.equal(status, 200, "the CSRF endpoint must answer");
    return body.csrfToken;
  }

  return {
    send,
    csrf,
    async register(email, name = "Cloud Username Test") {
      await csrf();
      const result = await send("/v1/dashboard/session/register", {
        method: "POST",
        csrf: true,
        body: { email, password: PASSWORD, name, turnstileToken: "test-token" },
      });
      if (result.status === 201) createdUserIds.push(result.body.user.id);
      return result;
    },
    async login(email) {
      await csrf();
      return send("/v1/dashboard/session/login", {
        method: "POST",
        csrf: true,
        body: { email, password: PASSWORD, turnstileToken: "test-token" },
      });
    },
    async refresh() {
      return send("/v1/dashboard/session/refresh", { method: "POST", csrf: true });
    },
    async me() {
      return send("/v1/dashboard/session/me");
    },
    async updateProfile(updates) {
      return send("/v1/dashboard/session/me/update", { method: "PATCH", csrf: true, body: updates });
    },
  };
}

describe("cloud_user identifier assignment", { skip: SKIP }, () => {
  let client;
  let database;

  before(async () => {
    client = createClient();
    database = new pg.Client({ ...DATABASE, ssl: { rejectUnauthorized: false } });
    await database.connect();
    // Fail early with a clear message when the API is not reachable.
    const { status } = await client.send("/healthz");
    assert.equal(status, 200, `the API at ${API_URL} must answer /healthz`);
  });

  after(async () => {
    try {
      for (const userId of createdUserIds) {
        // The outbox link is set to null on delete, so it goes first; the
        // profile, sessions and sign-in history cascade from the auth user.
        await database.query("DELETE FROM afucloud.email_outbox WHERE user_id = $1", [userId]);
        await database.query("DELETE FROM auth.users WHERE id = $1", [userId]);
      }
    } finally {
      await database.end();
    }
  });

  test("a new dashboard signup is issued an AfuCloud identifier", async () => {
    const { status, body } = await client.register(uniqueEmail("signup"));
    assert.equal(status, 201);
    assert.match(String(body.user.username), /^cloud_user_\d{3,6}$/);

    // AfuChat lists the handle on its own profile row, so the identifier has to
    // be there too — that is the name people see in AfuChat.
    const afuChat = await database.query("SELECT handle FROM public.profiles WHERE id = $1", [body.user.id]);
    assert.equal(afuChat.rows[0]?.handle, body.user.username);
  });

  test("signing in again keeps the issued identifier", async () => {
    const email = uniqueEmail("login-keeps");
    const registered = await client.register(email);
    assert.equal(registered.status, 201);
    const issued = registered.body.user.username;

    const { status, body } = await createClient().login(email);
    assert.equal(status, 200);
    assert.equal(body.user.username, issued);
  });

  test("a session refresh and a dashboard load leave the handle untouched", async () => {
    const email = uniqueEmail("refresh");
    const registered = await client.register(email);
    const issued = registered.body.user.username;

    const refreshed = await client.refresh();
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.body.user.username, issued);

    const me = await client.me();
    assert.equal(me.status, 200);
    assert.equal(me.body.username, issued);
  });

  test("a handle another Afu product set survives an AfuCloud sign-in", async () => {
    const email = uniqueEmail("external");
    const registered = await client.register(email);
    assert.equal(registered.status, 201);
    const chosen = `ada_${Date.now().toString(36)}`;

    const updated = await client.updateProfile({ username: chosen });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.username, chosen);

    const { status, body } = await createClient().login(email);
    assert.equal(status, 200);
    assert.equal(body.user.username, chosen);
    assert.doesNotMatch(String(body.user.username), /^cloud_user_/);
  });

  test("an existing account with no handle is not given one when it signs in", async () => {
    const email = uniqueEmail("legacy");
    const registered = await client.register(email);
    assert.equal(registered.status, 201);
    const userId = registered.body.user.id;

    // The account predates the shared handle, or another product never set one.
    await database.query("UPDATE accounts.profiles SET username = NULL WHERE user_id = $1", [userId]);

    const { status, body } = await createClient().login(email);
    assert.equal(status, 200);
    assert.equal(body.user.username, null, "signing in must not issue a cloud_user_ identifier");

    const refreshed = await client.refresh();
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.body.user.username, null);

    const me = await client.me();
    assert.equal(me.status, 200);
    assert.equal(me.body.username, null);
  });
});
