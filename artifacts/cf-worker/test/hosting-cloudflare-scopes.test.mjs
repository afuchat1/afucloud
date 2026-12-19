import assert from "node:assert/strict";
import test from "node:test";
import { missingHostingScopes } from "../src/lib/cloudflare-hosting-scopes.ts";

test("Connections granted before Pages access was added are reported as missing hosting scopes", () => {
  const legacy = ["zone.read", "dns.read", "dns.write", "offline_access"];
  assert.deepEqual(missingHostingScopes(legacy), ["account-settings.read", "page.read", "page.write"]);
});

test("Connections granted Pages and account access need nothing", () => {
  const current = ["account-settings.read", "zone.read", "dns.read", "dns.write", "page.read", "page.write", "offline_access"];
  assert.deepEqual(missingHostingScopes(current), []);
});

test("Only the specific missing hosting scopes are reported", () => {
  assert.deepEqual(missingHostingScopes(["account-settings.read", "page.read"]), ["page.write"]);
});

test("An absent scope list reports every hosting scope", () => {
  assert.deepEqual(missingHostingScopes(undefined), ["account-settings.read", "page.read", "page.write"]);
});
