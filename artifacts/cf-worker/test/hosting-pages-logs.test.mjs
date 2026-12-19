import assert from "node:assert/strict";
import test from "node:test";

import { normalizePagesLogs } from "../src/lib/pages-logs.ts";

// Shape captured from the live Cloudflare Pages API:
// GET /accounts/{account}/pages/projects/{project}/deployments/{id}/history/logs
const liveResponse = {
  total: 2,
  includes_container_logs: true,
  data: [
    { ts: "2026-12-19T19:32:14.117817Z", line: "Cloning repository..." },
    { ts: "2026-12-19T19:32:15.000000Z", line: "Installing dependencies" },
  ],
};

test("normalizePagesLogs reads the wrapped data array Cloudflare returns", () => {
  const logs = normalizePagesLogs(liveResponse);
  assert.equal(logs.length, 2);
  assert.equal(logs[0].line, "Cloning repository...");
  assert.equal(logs[1].ts, "2026-12-19T19:32:15.000000Z");
});

test("normalizePagesLogs still accepts a bare array", () => {
  const logs = normalizePagesLogs([{ ts: "2026-12-19T19:32:14.000Z", line: "Done" }]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].line, "Done");
});

test("normalizePagesLogs returns nothing for a missing payload", () => {
  assert.deepEqual(normalizePagesLogs(undefined), []);
  assert.deepEqual(normalizePagesLogs({ total: 0 }), []);
});
