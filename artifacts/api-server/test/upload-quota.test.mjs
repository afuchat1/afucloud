import assert from "node:assert/strict";
import test from "node:test";
import { evaluateUploadQuota } from "../src/lib/upload-quota.ts";

const GB = 1024 * 1024 * 1024;
const free = { planName: "Free", limitBytes: 2 * GB, usedBytes: 0, maxFileSizeBytes: 10 * 1024 * 1024 };

test("a file within the plan's size and storage allowance is allowed", () => {
  assert.deepEqual(evaluateUploadQuota(free, 5 * 1024 * 1024), { allowed: true });
});

test("a file over the plan's single-file limit is refused with 413", () => {
  const decision = evaluateUploadQuota(free, 11 * 1024 * 1024);
  assert.equal(decision.allowed, false);
  assert.equal(decision.status, 413);
  assert.match(decision.error, /Free plan allows single files up to 10 MB/);
});

test("an upload that would pass the plan's total storage is refused with 403", () => {
  const nearlyFull = { ...free, usedBytes: 2 * GB - 1024 * 1024 };
  const decision = evaluateUploadQuota(nearlyFull, 2 * 1024 * 1024);
  assert.equal(decision.allowed, false);
  assert.equal(decision.status, 403);
  assert.match(decision.error, /2 GB of storage across all projects/);
  assert.match(decision.error, /upgrade your plan/);
});

test("an upload that lands exactly on the allowance still fits", () => {
  const nearlyFull = { ...free, usedBytes: 2 * GB - 5 * 1024 * 1024 };
  assert.deepEqual(evaluateUploadQuota(nearlyFull, 5 * 1024 * 1024), { allowed: true });
});

test("an account already at its allowance cannot upload at all", () => {
  const full = { ...free, usedBytes: 2 * GB };
  const decision = evaluateUploadQuota(full, 1);
  assert.equal(decision.allowed, false);
  assert.equal(decision.status, 403);
});

test("a retried confirmation that adds no new bytes is allowed at the limit", () => {
  const full = { ...free, usedBytes: 2 * GB };
  assert.deepEqual(evaluateUploadQuota(full, 0), { allowed: true });
});
