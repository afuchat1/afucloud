/**
 * Integration tests for plan-based project pausing over the real HTTP routes.
 *
 * They talk to a running API and the database it uses, so they are opt-in:
 * without AFUCLOUD_TEST_API_URL every test is skipped. Each test creates its own
 * account and `after` removes it again, together with the projects, API keys and
 * queued email the routes wrote for it.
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

  async function send(path, { method = "GET", body, csrf = false, bearer } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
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
    async register(email, name = "Project Pause Test") {
      await csrf();
      const result = await send("/v1/dashboard/session/register", {
        method: "POST",
        csrf: true,
        body: { email, password: PASSWORD, name, turnstileToken: "test-token" },
      });
      if (result.status === 201) createdUserIds.push(result.body.user.id);
      return result;
    },
  };
}

describe("plan-based project pausing", { skip: SKIP }, () => {
  let client;
  let database;

  before(async () => {
    client = createClient();
    database = new pg.Client({ ...DATABASE, ssl: { rejectUnauthorized: false } });
    await database.connect();
    const { status } = await client.send("/healthz");
    assert.equal(status, 200, `the API at ${API_URL} must answer /healthz`);
  });

  after(async () => {
    try {
      for (const userId of createdUserIds) {
        await database.query("DELETE FROM afucloud.email_outbox WHERE user_id = $1", [userId]);
        await database.query("DELETE FROM auth.users WHERE id = $1", [userId]);
      }
    } finally {
      await database.end();
    }
  });

  test("a free plan keeps two projects active and swaps them by hand", async () => {
    const registered = await client.register(uniqueEmail("pause-swap"));
    assert.equal(registered.status, 201);

    const create = async (name) => client.send("/v1/projects", { method: "POST", csrf: true, body: { name } });
    const pause = (id) => client.send(`/v1/projects/${id}/pause`, { method: "POST", csrf: true });
    const resume = (id) => client.send(`/v1/projects/${id}/resume`, { method: "POST", csrf: true });

    const first = await create("First project");
    assert.equal(first.status, 201);
    const second = await create("Second project");
    assert.equal(second.status, 201);

    // Two active projects is the free allowance, so a third waits for a slot.
    const third = await create("Third project");
    assert.equal(third.status, 402, "the free plan must refuse a third active project");

    const paused = await pause(second.body.id);
    assert.equal(paused.status, 200);
    assert.ok(paused.body.pausedAt, "pausing records when the project stopped serving");

    const thirdAgain = await create("Third project");
    assert.equal(thirdAgain.status, 201);

    // Resuming is a swap: both slots are taken, so the API refuses it.
    const blocked = await resume(second.body.id);
    assert.equal(blocked.status, 402);
    assert.match(String(blocked.body.error), /Pause another project first/);

    assert.equal((await pause(first.body.id)).status, 200);
    const resumed = await resume(second.body.id);
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.pausedAt, null);
  });

  test("opening the dashboard pauses what the plan no longer allows", async () => {
    const registered = await client.register(uniqueEmail("pause-sweep"));
    assert.equal(registered.status, 201);
    const userId = registered.body.user.id;

    // Projects that existed while the account was allowed more of them.
    for (const [index, name] of ["Older site", "Middle site", "Newer site"].entries()) {
      await database.query(
        "INSERT INTO afucloud.projects (name, slug, user_id, created_at) VALUES ($1, $2, $3, now() + ($4 || ' seconds')::interval)",
        [name, `pause-sweep-${index}`, userId, index],
      );
    }

    const { status, body } = await client.send("/v1/projects");
    assert.equal(status, 200);
    const active = body.filter(project => !project.pausedAt);
    const paused = body.filter(project => project.pausedAt);
    assert.equal(active.length, 2, "the free plan keeps two projects active");
    assert.equal(paused.length, 1, "the rest are paused instead of deleted");
    assert.equal(paused[0].pauseReason, "plan_limit");
    assert.equal(paused[0].name, "Older site", "the newest work keeps serving");
  });

  test("a paused project answers its API key with 402", async () => {
    const registered = await client.register(uniqueEmail("pause-key"));
    assert.equal(registered.status, 201);
    const project = await client.send("/v1/projects", { method: "POST", csrf: true, body: { name: "Keyed project" } });
    assert.equal(project.status, 201);
    const projectId = project.body.id;

    const key = await client.send(`/v1/projects/${projectId}/api-keys`, {
      method: "POST",
      csrf: true,
      body: { name: "Test key", scopes: ["project:*"] },
    });
    assert.equal(key.status, 201);
    const secret = key.body.secret;

    const serving = await client.send("/v1/projects", { bearer: secret });
    assert.equal(serving.status, 200, "an active project answers its API key");

    assert.equal((await client.send(`/v1/projects/${projectId}/pause`, { method: "POST", csrf: true })).status, 200);

    const paused = await client.send("/v1/projects", { bearer: secret });
    assert.equal(paused.status, 402, "a paused project must not answer API requests");
    assert.equal(paused.body.projectPaused, true);
  });
});
