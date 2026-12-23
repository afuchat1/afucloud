import assert from "node:assert/strict";
import test from "node:test";
import {
  generatePlatformUsername,
  normalizeUsername,
  usernameError,
} from "../src/lib/username.ts";

test("an automatically created username identifies AfuCloud", () => {
  assert.equal(generatePlatformUsername(() => 0), "cloud_user_001");
  assert.match(generatePlatformUsername(), /^cloud_user_\d{3,6}$/);
});

test("a submitted username is trimmed and lowercased", () => {
  assert.equal(normalizeUsername("  Cloud_Fan01 "), "cloud_fan01");
  assert.equal(normalizeUsername("   "), null);
});

test("a person may choose a handle but not a platform identifier", () => {
  assert.equal(usernameError("ada_lovelace"), null);
  assert.match(String(usernameError("Ada Lovelace")), /3–30 characters/);
  assert.match(String(usernameError("cloud_user_011")), /reserved/);
});
