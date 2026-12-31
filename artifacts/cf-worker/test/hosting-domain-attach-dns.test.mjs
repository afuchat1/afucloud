import assert from "node:assert/strict";
import test from "node:test";

import { CloudflareRequestError } from "@workspace/cloudflare-integration";
import { clearStaleSiteRecords, pointHostingDomainAtSite } from "../src/lib/hosting-dns.ts";
import { requestError } from "../src/lib/hosting-errors.ts";

const HOST = "www.afuchat.com";
const ZONE_ID = "zone-1";
const TARGET = "preview-website.afuchat.com";

/**
 * A Cloudflare stand-in for the afuchat.com zone. Every call is recorded so a
 * test can assert which records were deleted and which were left alone.
 */
function cloudflareStub(records) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const path = url.pathname.replace("/client/v4/", "");
    calls.push({ method, path });

    const json = result =>
      new Response(JSON.stringify({ success: true, errors: [], messages: [], result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    if (path === "zones") {
      const wanted = url.searchParams.get("name");
      return json(wanted === "afuchat.com" ? [{ id: ZONE_ID, name: "afuchat.com" }] : []);
    }
    if (path === `zones/${ZONE_ID}/dns_records` && method === "GET") {
      return json(records.filter(record => record.name === url.searchParams.get("name")));
    }
    if (path.startsWith(`zones/${ZONE_ID}/dns_records/`) && method === "DELETE") {
      return json({ id: path.split("/").pop() });
    }
    if (path === `zones/${ZONE_ID}/dns_records` && method === "POST") {
      return json({ id: "rec-created" });
    }
    throw new Error(`unexpected request ${method} ${path}`);
  };
  return calls;
}

test("A record left by the site a domain came from is cleared before attaching", async () => {
  const calls = cloudflareStub([
    { id: "rec-old", name: HOST, type: "CNAME", content: "afuchat.pages.dev" },
  ]);

  assert.equal(await clearStaleSiteRecords("token", HOST), true);
  assert.deepEqual(
    calls.filter(call => call.method === "DELETE").map(call => call.path),
    [`zones/${ZONE_ID}/dns_records/rec-old`],
  );
});

test("A record aimed anywhere else is never cleared", async () => {
  const calls = cloudflareStub([
    { id: "rec-other", name: HOST, type: "CNAME", content: "shop.example.net" },
    { id: "rec-spf", name: HOST, type: "TXT", content: "v=spf1 -all" },
  ]);

  assert.equal(await clearStaleSiteRecords("token", HOST), false);
  assert.deepEqual(calls.filter(call => call.method === "DELETE"), []);
});

test("The record the provider publishes for a Worker site is not a conflict", async () => {
  cloudflareStub([{ id: "rec-www", name: HOST, type: "AAAA", content: "100::" }]);

  const outcome = await pointHostingDomainAtSite("token", HOST, TARGET);
  assert.equal(outcome.configured, true);
  assert.match(outcome.message, /already points/);
});

test("A domain whose DNS records AfuCloud does not manage says so", () => {
  const error = new CloudflareRequestError(
    "Hostname 'www.afuchat.com' already has externally managed DNS records (A, CNAME, etc). Delete them first or try a different hostname.",
    409,
    undefined,
    409,
  );

  assert.deepEqual(requestError(error), {
    status: 409,
    message:
      "This domain already has DNS records AfuCloud does not manage. Remove or update them, then add the domain again.",
  });
});
