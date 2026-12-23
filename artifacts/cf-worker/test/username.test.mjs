import assert from "node:assert/strict";
import test from "node:test";
import {
  AFUCLOUD_USERNAME_PREFIX,
  generatePlatformUsername,
  normalizeUsername,
  usernameError,
} from "../src/lib/username.ts";

test("platform usernames carry the AfuCloud prefix and at least three digits", () => {
  assert.equal(generatePlatformUsername(() => 0), "cloud_user_001");
  assert.equal(generatePlatformUsername(() => 0.01), "cloud_user_10000");
  assert.equal(generatePlatformUsername(() => 0.999999), "cloud_user_999999");
  assert.match(generatePlatformUsername(), /^cloud_user_\d{3,6}$/);
  assert.ok(generatePlatformUsername().startsWith(AFUCLOUD_USERNAME_PREFIX));
});

test("a submitted username is trimmed and lowercased", () => {
  assert.equal(normalizeUsername("  Cloud_Fan01 "), "cloud_fan01");
  assert.equal(normalizeUsername(""), null);
  assert.equal(normalizeUsername(undefined), null);
  assert.equal(normalizeUsername(42), null);
});

test("a person may choose a handle but not a platform identifier", () => {
  assert.equal(usernameError("ada_lovelace"), null);
  assert.equal(usernameError("a1b"), null);
  assert.match(String(usernameError("ab")), /3–30 characters/);
  assert.match(String(usernameError("Ada Lovelace")), /3–30 characters/);
  assert.match(String(usernameError("1ada")), /3–30 characters/);
  assert.match(String(usernameError("cloud_user_011")), /reserved/);
});
