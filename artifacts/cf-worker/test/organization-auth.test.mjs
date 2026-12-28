import assert from "node:assert/strict";
import test from "node:test";
import { resolveAccountOrganization } from "../src/lib/organization-context.ts";
import { ORGANIZATION_PERMISSIONS } from "../src/lib/organization-permissions.ts";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OWN_ORG = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG = "33333333-3333-4333-8333-333333333333";
const OWN_MEMBERSHIP = { organization_id: OWN_ORG, role: "owner", permissions: [...ORGANIZATION_PERMISSIONS] };

/** A tenant store where the account belongs to OWN_ORG only. */
function tenantStore({ memberships = {}, defaultOrg = { organization_id: OWN_ORG, role: "owner" }, createFails = false } = {}) {
  const calls = [];
  return {
    calls,
    async getOrganizationMembership(organizationId) {
      calls.push(`membership:${organizationId}`);
      return memberships[organizationId] ?? null;
    },
    async getDefaultOrganizationMembership() {
      calls.push("default");
      return defaultOrg;
    },
    async getUserById() {
      return { full_name: "Test User" };
    },
    async createOrganization(data) {
      calls.push(`create:${data.slug}`);
      if (createFails) throw new Error("duplicate slug");
      return { id: OWN_ORG };
    },
    async addOrganizationMember(data) {
      calls.push(`add:${data.user_id}`);
      return data;
    },
  };
}

async function quiet(run) {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    await run();
  } finally {
    console.warn = originalWarn;
  }
}

test("a saved organization the account does not belong to falls back to the account tenant", async () => {
  await quiet(async () => {
    const store = tenantStore();
    const resolution = await resolveAccountOrganization(store, { userId: USER_ID, requested: OTHER_ORG });
    assert.deepEqual(resolution, { membership: OWN_MEMBERSHIP });
    assert.deepEqual(store.calls, [`membership:${OTHER_ORG}`, "default"]);
  });
});

test("a saved organization the account belongs to is used as-is", async () => {
  const store = tenantStore({ memberships: { [OWN_ORG]: { organization_id: OWN_ORG, role: "owner" } } });
  const resolution = await resolveAccountOrganization(store, { userId: USER_ID, requested: OWN_ORG });
  assert.deepEqual(resolution, { membership: OWN_MEMBERSHIP });
  assert.deepEqual(store.calls, [`membership:${OWN_ORG}`]);
});

test("no saved organization resolves the account tenant", async () => {
  const store = tenantStore();
  const resolution = await resolveAccountOrganization(store, { userId: USER_ID });
  assert.deepEqual(resolution, { membership: OWN_MEMBERSHIP });
  assert.deepEqual(store.calls, ["default"]);
});

test("a malformed saved organization is still rejected", async () => {
  const store = tenantStore();
  const resolution = await resolveAccountOrganization(store, { userId: USER_ID, requested: "not-an-organization" });
  assert.deepEqual(resolution, {
    error: { message: "Invalid organization identifier", status: 400 },
  });
  assert.deepEqual(store.calls, []);
});

test("an account with no tenant gets its own on first use", async () => {
  const store = tenantStore({ defaultOrg: null });
  const resolution = await resolveAccountOrganization(store, { userId: USER_ID });
  assert.deepEqual(resolution, { membership: OWN_MEMBERSHIP });
  assert.deepEqual(store.calls, ["default", `create:tenant-${USER_ID.replace(/-/g, "")}`, `add:${USER_ID}`]);
});

test("an account whose tenant cannot be provisioned is reported", async () => {
  const store = tenantStore({ defaultOrg: null, createFails: true });
  const resolution = await resolveAccountOrganization(store, { userId: USER_ID });
  assert.deepEqual(resolution, {
    error: { message: "No organization is available for this account", status: 403 },
  });
});

test("a member's resolved access is exactly what the organization granted", async () => {
  const store = tenantStore({
    memberships: {
      [OWN_ORG]: { organization_id: OWN_ORG, role: "member", permissions: ["hosting.deploy", "not.a.permission"] },
    },
  });
  const resolution = await resolveAccountOrganization(store, { userId: USER_ID, requested: OWN_ORG });
  assert.deepEqual(resolution, {
    membership: { organization_id: OWN_ORG, role: "member", permissions: ["hosting.deploy"] },
  });
});
