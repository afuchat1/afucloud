// Image projects, storage containers and API tokens belong to an organization,
// not to the account that created them. These tests pin the queries the API
// builds, so a member of the organization sees the same resources as its owner
// and no query falls back to the creator's account.
import assert from "node:assert/strict";
import test from "node:test";
import { createDbClient } from "../src/lib/db.ts";

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG_ID = "33333333-3333-4333-8333-333333333333";
const USER_ID = "11111111-1111-4111-8111-111111111111";

const env = {
  SUPABASE_URL: "https://database.invalid",
  SUPABASE_SERVICE_KEY: "test-service-key",
};

/** Records every request the client makes and answers with an empty row set. */
async function withRecorder(run) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", body: init.body });
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    await run(calls, createDbClient(env));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("projects are listed and read by organization, not by creator", async () => {
  await withRecorder(async (calls, db) => {
    await db.getProjects(ORG_ID);
    assert.match(calls[0].url, new RegExp(`/projects\\?organization_id=eq\\.${ORG_ID}`));
    assert.doesNotMatch(calls[0].url, /user_id=/);

    await db.getProject("project-1", ORG_ID);
    assert.match(calls[1].url, /id=eq\.project-1/);
    assert.match(calls[1].url, new RegExp(`organization_id=eq\\.${ORG_ID}`));

    // Another organization's member must not reach this project.
    await db.getProject("project-1", OTHER_ORG_ID);
    assert.match(calls[2].url, new RegExp(`organization_id=eq\\.${OTHER_ORG_ID}`));
  });
});

test("a new project records the organization and its creator", async () => {
  await withRecorder(async (calls, db) => {
    await db.createProject({
      name: "Images",
      slug: "images",
      user_id: USER_ID,
      organization_id: ORG_ID,
    });
    const body = JSON.parse(String(calls[0].body));
    assert.equal(body.organization_id, ORG_ID);
    assert.equal(body.user_id, USER_ID);
  });
});

test("storage containers are scoped by organization", async () => {
  await withRecorder(async (calls, db) => {
    await db.getStorageContainers(ORG_ID);
    assert.match(calls[0].url, new RegExp(`/storage_containers\\?organization_id=eq\\.${ORG_ID}`));
    assert.doesNotMatch(calls[0].url, /user_id=/);

    await db.getStorageContainer("container-1", ORG_ID);
    assert.match(calls[1].url, new RegExp(`organization_id=eq\\.${ORG_ID}`));

    await db.updateStorageContainer("container-1", ORG_ID, { name: "Renamed" });
    assert.match(calls[2].url, new RegExp(`organization_id=eq\\.${ORG_ID}`));

    await db.deleteStorageContainer("container-1", ORG_ID);
    assert.equal(calls[3].method, "DELETE");
    assert.match(calls[3].url, new RegExp(`organization_id=eq\\.${ORG_ID}`));
  });
});

test("storage objects belong to their container, so every member reads them", async () => {
  await withRecorder(async (calls, db) => {
    await db.getStorageObjects("container-1");
    assert.match(calls[0].url, /container_id=eq\.container-1/);
    assert.doesNotMatch(calls[0].url, /user_id=/);

    await db.getStorageObjectByKey("containers/creator/container-1/logo.png", "container-1");
    assert.match(calls[1].url, /object_key=eq\./);
    assert.match(calls[1].url, /container_id=eq\.container-1/);
    assert.doesNotMatch(calls[1].url, /user_id=/);

    await db.deleteStorageObject("object-1", "container-1");
    assert.equal(calls[2].method, "DELETE");
    assert.doesNotMatch(calls[2].url, /user_id=/);
  });
});

test("API tokens are issued, listed and revoked inside an organization", async () => {
  await withRecorder(async (calls, db) => {
    await db.getPersonalTokens(ORG_ID);
    assert.match(calls[0].url, new RegExp(`/personal_tokens\\?organization_id=eq\\.${ORG_ID}`));
    assert.doesNotMatch(calls[0].url, /user_id=/);

    await db.createPersonalToken({ organization_id: ORG_ID, user_id: USER_ID, name: "CI" });
    const body = JSON.parse(String(calls[1].body));
    assert.equal(body.organization_id, ORG_ID);

    await db.revokePersonalToken("token-1", ORG_ID);
    assert.match(calls[2].url, new RegExp(`organization_id=eq\\.${ORG_ID}`));
    assert.equal(JSON.parse(String(calls[2].body)).revoked_at !== undefined, true);
  });
});

test("plan usage counts the organization's projects and images", async () => {
  await withRecorder(async (calls, db) => {
    await db.getAccountStorageUsed(ORG_ID);
    assert.match(calls[0].url, new RegExp(`/projects\\?organization_id=eq\\.${ORG_ID}`));
  });
});

test("the billing account of an organization is its creator", async () => {
  await withRecorder(async (calls, db) => {
    await db.getOrganizationBillingUserId(ORG_ID);
    assert.match(calls[0].url, new RegExp(`/organizations\\?id=eq\\.${ORG_ID}`));
    assert.match(calls[0].url, /select=created_by/);
  });
});
