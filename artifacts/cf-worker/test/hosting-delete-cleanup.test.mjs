import assert from "node:assert/strict";
import test from "node:test";

import { detachHostedSiteDomains, removeHostingDomainRecords } from "../src/lib/hosting-dns.ts";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const PROJECT = "afu-afucloud-2cbeb7-mondi8sso3";
const PLATFORM_HOST = "preview-afucloud-2cbeb7-mondi8sso3.afuchat.com";
const CUSTOM_HOST = "aful.afuchat.com";
const ZONE_ID = "zone-1";

/**
 * A Cloudflare stand-in for the two hostnames of one site: the platform
 * hostname and a customer domain. It records every call so the test can assert
 * what a site deletion leaves behind.
 */
function cloudflareStub() {
  const calls = [];
  const records = [
    // The platform hostname's own record, aimed at the provider project.
    { id: "rec-platform", name: PLATFORM_HOST, type: "CNAME", content: `${PROJECT}.pages.dev` },
    // The customer domain, aimed at the platform hostname.
    { id: "rec-custom", name: CUSTOM_HOST, type: "CNAME", content: PLATFORM_HOST },
    // An unrelated record with the same name must survive.
    { id: "rec-unrelated", name: CUSTOM_HOST, type: "TXT", content: "v=spf1 -all" },
  ];
  const domains = [PLATFORM_HOST, CUSTOM_HOST];

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const path = url.pathname.replace("/client/v4/", "");
    calls.push({ method, path, search: url.search });

    const json = (result, success = true) =>
      new Response(JSON.stringify({ success, errors: [], messages: [], result }), {
        status: success ? 200 : 400,
        headers: { "content-type": "application/json" },
      });

    if (url.hostname === "cloudflare-dns.com") {
      return json({ Answer: [{ type: 1, data: "203.0.113.10" }] });
    }

    if (path === "zones") {
      const name = url.searchParams.get("name");
      return json(name === "afuchat.com" ? [{ id: ZONE_ID, name: "afuchat.com" }] : []);
    }

    if (path === `accounts/${ACCOUNT}/pages/projects/${PROJECT}/domains`) {
      return json(domains.map(name => ({ name, status: "active" })));
    }

    const domainMatch = path.match(/^accounts\/[^/]+\/pages\/projects\/[^/]+\/domains\/(.+)$/);
    if (domainMatch && method === "DELETE") {
      const host = decodeURIComponent(domainMatch[1]);
      const index = domains.indexOf(host);
      if (index >= 0) domains.splice(index, 1);
      return json({});
    }

    if (path === `zones/${ZONE_ID}/dns_records`) {
      const name = url.searchParams.get("name");
      return json(records.filter(record => record.name === name));
    }

    const recordMatch = path.match(new RegExp(`^zones/${ZONE_ID}/dns_records/(.+)$`));
    if (recordMatch && method === "DELETE") {
      const index = records.findIndex(record => record.id === recordMatch[1]);
      if (index >= 0) records.splice(index, 1);
      return json({});
    }

    if (path === `zones/${ZONE_ID}/rulesets/phases/http_request_dynamic_redirect/entrypoint`) {
      return json({ rules: [] });
    }

    throw new Error(`unexpected Cloudflare call: ${method} ${path}`);
  };

  return { calls, records, domains };
}

test("Deleting a site detaches every hostname it published", async () => {
  const stub = cloudflareStub();
  await detachHostedSiteDomains("token", {}, ACCOUNT, PROJECT);

  const detached = stub.calls
    .filter(call => call.method === "DELETE" && call.path.includes("/domains/"))
    .map(call => decodeURIComponent(call.path.split("/domains/")[1]));
  assert.deepEqual(detached.sort(), [CUSTOM_HOST, PLATFORM_HOST].sort());
  assert.deepEqual(stub.domains, [], "no hostname is left attached to the deleted site");
});

test("Deleting a site removes the DNS records that pointed at it", async () => {
  const stub = cloudflareStub();
  await detachHostedSiteDomains("token", {}, ACCOUNT, PROJECT);

  const deleted = stub.calls
    .filter(call => call.method === "DELETE" && call.path.includes("/dns_records/"))
    .map(call => call.path.split("/dns_records/")[1])
    .sort();
  assert.deepEqual(deleted, ["rec-custom", "rec-platform"]);
  assert.deepEqual(
    stub.records.map(record => record.id),
    ["rec-unrelated"],
    "a record that never pointed at the site is kept",
  );
});

test("A record aimed somewhere else is never removed", async () => {
  const stub = cloudflareStub();
  await removeHostingDomainRecords("token", CUSTOM_HOST, ["other-site.pages.dev"]);

  assert.deepEqual(
    stub.records.map(record => record.id).sort(),
    ["rec-custom", "rec-platform", "rec-unrelated"],
    "nothing is deleted when the hostname does not point at this site",
  );
});

test("Deletion still finishes when the provider rejects a hostname", async () => {
  const stub = cloudflareStub();
  const providerFetch = globalThis.fetch;
  const attempted = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if ((init.method ?? "GET").toUpperCase() === "DELETE" && url.pathname.includes("/domains/")) {
      attempted.push(url.pathname.split("/domains/")[1]);
      return new Response(JSON.stringify({ success: false, errors: [{ message: "nope" }] }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    return providerFetch(input, init);
  };

  await assert.doesNotReject(() => detachHostedSiteDomains("token", {}, ACCOUNT, PROJECT));
  assert.equal(attempted.length, 2, "every hostname is still attempted");
  assert.equal(stub.domains.length, 2, "the failed hostnames stay attached rather than reporting success");
});
