import assert from "node:assert/strict";
import test from "node:test";
import { CloudflareRequestError } from "@workspace/cloudflare-integration";
import {
  CLOUDFLARE_GITHUB_LINK_MESSAGE,
  cloudflareResponseError,
  HOSTING_NOT_CONFIGURED_MESSAGE,
  isGitHubLinkError,
  PAGES_REQUEST_FAILED,
  requestError,
} from "../src/lib/hosting-errors.ts";

test("Cloudflare's error code and message survive a failed Pages request", () => {
  const error = cloudflareResponseError(403, [
    { code: 8000011, message: "There is an internal issue with your Cloudflare Pages Git installation." },
  ]);

  assert.ok(error instanceof CloudflareRequestError);
  assert.equal(error.code, "8000011");
  assert.equal(error.status, 403);
  assert.equal(error.message, "There is an internal issue with your Cloudflare Pages Git installation.");
  assert.equal(isGitHubLinkError(error), true);
});

test("A repository that cannot be prepared for hosting never sends the customer to the provider", () => {
  for (const code of [8000010, 8000011, 8000124]) {
    const mapped = requestError(cloudflareResponseError(403, [{ code, message: "GitHub authorization required" }]));

    assert.equal(mapped.status, 409);
    assert.equal(mapped.message, CLOUDFLARE_GITHUB_LINK_MESSAGE);
    assert.match(mapped.message, /contact AfuCloud support/);
    assert.doesNotMatch(mapped.message, /Cloudflare|dashboard|Pages/i);
  }
});

test("A Pages permission failure never asks the customer to reconnect a provider account", () => {
  // Sites deploy into AfuCloud's own account, so the customer has no account to
  // reconnect and the failure is ours to fix.
  const mapped = requestError(new CloudflareRequestError("Authentication error", 403));

  assert.equal(mapped.status, 502);
  assert.doesNotMatch(mapped.message, /Cloudflare|Reconnect|account/i);
  assert.match(mapped.message, /contact AfuCloud support/);
});

test("Provider wording stays out of the message the customer reads", () => {
  const mapped = requestError(
    cloudflareResponseError(400, [
      {
        code: 8000000,
        message: "This repository is being used for a Cloudflare Pages project on a different Cloudflare account.",
      },
    ]),
  );

  assert.equal(mapped.status, 422);
  assert.doesNotMatch(mapped.message, /Cloudflare|Pages/i);
  assert.match(mapped.message, /Check the repository authorization/);
});

test("A missing platform credential is reported as setup, never as a temporary outage", () => {
  // cloudflarePlatformAccessToken throws this before any provider call is made.
  const mapped = requestError(new CloudflareRequestError("AfuCloud hosting is not configured", 503));

  assert.equal(mapped.status, 503);
  assert.equal(mapped.message, HOSTING_NOT_CONFIGURED_MESSAGE);
  assert.doesNotMatch(mapped.message, /temporarily unavailable|Cloudflare/i);
  assert.match(mapped.message, /contact AfuCloud support/i);
});

test("A rejection without an explanation keeps the actionable generic message", () => {
  const mapped = requestError(new CloudflareRequestError(PAGES_REQUEST_FAILED, 400));

  assert.equal(mapped.status, 422);
  assert.match(mapped.message, /Check the repository authorization and project settings/);
});
