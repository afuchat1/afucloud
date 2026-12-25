import assert from "node:assert/strict";
import test from "node:test";
import { CLOUDFLARE_TOKEN_REFRESH_MARGIN_MS, tokenRefreshDue } from "@workspace/cloudflare-integration";

const MINUTE = 60_000;
const now = Date.UTC(2026, 0, 1, 12, 0, 0);

test("The refresh-ahead margin is five minutes", () => {
  assert.equal(CLOUDFLARE_TOKEN_REFRESH_MARGIN_MS, 5 * MINUTE);
});

test("A token inside the five-minute margin is refreshed before it can expire", () => {
  assert.equal(tokenRefreshDue(now + 4 * MINUTE, now), true);
  assert.equal(tokenRefreshDue(now + 5 * MINUTE, now), true);
});

test("A token with more than five minutes left is used as it is", () => {
  assert.equal(tokenRefreshDue(now + 5 * MINUTE + 1, now), false);
  assert.equal(tokenRefreshDue(now + 15 * MINUTE, now), false);
});

test("An already expired or unreadable expiry is treated as due", () => {
  assert.equal(tokenRefreshDue(now - 1, now), true);
  assert.equal(tokenRefreshDue(Number.NaN, now), true);
});
