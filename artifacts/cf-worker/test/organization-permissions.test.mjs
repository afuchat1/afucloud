import assert from "node:assert/strict";
import test from "node:test";
import {
  ORGANIZATION_PERMISSIONS,
  ORGANIZATION_PERMISSION_GROUPS,
  defaultPermissionsForRole,
  effectiveOrganizationPermissions,
  hasOrganizationPermission,
  normalizeOrganizationPermissions,
  presetForKey,
} from "../src/lib/organization-permissions.ts";

test("the catalog covers every platform area and has no duplicate keys", () => {
  const keys = ORGANIZATION_PERMISSION_GROUPS.flatMap(group => group.permissions.map(permission => permission.key));
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(keys, [...ORGANIZATION_PERMISSIONS]);
  for (const area of ["organization.settings", "organization.members", "organization.billing", "hosting.projects", "cloud.projects", "developer.keys"]) {
    assert.ok(keys.includes(area), `${area} is missing from the catalog`);
  }
});

test("an owner always holds every permission", () => {
  assert.deepEqual(effectiveOrganizationPermissions("owner", []), [...ORGANIZATION_PERMISSIONS]);
  assert.equal(hasOrganizationPermission("owner", undefined, "organization.billing"), true);
});

test("a member holds only the permissions the organization granted", () => {
  assert.deepEqual(effectiveOrganizationPermissions("member", ["hosting.deploy"]), ["hosting.deploy"]);
  assert.equal(hasOrganizationPermission("member", ["hosting.deploy"], "hosting.deploy"), true);
  assert.equal(hasOrganizationPermission("member", ["hosting.deploy"], "organization.billing"), false);
  assert.deepEqual(effectiveOrganizationPermissions("member", undefined), []);
});

test("unknown and duplicate permissions are dropped", () => {
  assert.deepEqual(
    normalizeOrganizationPermissions(["hosting.deploy", "hosting.deploy", "made.up", 42, null]),
    ["hosting.deploy"],
  );
  assert.deepEqual(normalizeOrganizationPermissions("hosting.deploy"), []);
});

test("role defaults match what the migration backfilled", () => {
  assert.deepEqual(defaultPermissionsForRole("owner"), [...ORGANIZATION_PERMISSIONS]);
  assert.ok(!defaultPermissionsForRole("admin").includes("organization.billing"));
  assert.ok(defaultPermissionsForRole("admin").includes("hosting.projects"));
  assert.deepEqual(defaultPermissionsForRole("member"), []);
});

test("the read-only preset grants nothing and full access grants everything", () => {
  assert.deepEqual(presetForKey("read-only")?.permissions, []);
  assert.deepEqual(presetForKey("full")?.permissions, [...ORGANIZATION_PERMISSIONS]);
  assert.equal(presetForKey("nope"), null);
});
