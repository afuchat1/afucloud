import assert from "node:assert/strict";
import test from "node:test";
import { CloudflareRequestError } from "@workspace/cloudflare-integration";
import {
  cloudflarePlatformAccountId,
  getCloudflarePlatformAccessToken,
} from "../src/lib/cloudflare-account-token.ts";

test("Every site deploys with AfuCloud's own provider account and token", () => {
  const env = { CLOUDFLARE_API_TOKEN: "platform-token", CLOUDFLARE_ACCOUNT_ID: "platform-account" };

  assert.equal(getCloudflarePlatformAccessToken(env), "platform-token");
  assert.equal(cloudflarePlatformAccountId(env), "platform-account");
});

test("A missing platform token is AfuCloud's configuration problem, not a customer action", () => {
  assert.throws(
    () => getCloudflarePlatformAccessToken({}),
    error => {
      assert.ok(error instanceof CloudflareRequestError);
      assert.equal(error.status, 503);
      assert.match(error.message, /AfuCloud hosting is not configured/);
      return true;
    },
  );
  assert.throws(() => cloudflarePlatformAccountId({}), /AfuCloud hosting is not configured/);
});
