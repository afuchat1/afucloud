import assert from "node:assert/strict";
import test from "node:test";

import { dnsConfigurationText, dnsRecordValues } from "../src/lib/hosting-dns-record.ts";

function rootDomain(overrides = {}) {
  return {
    hostname: "example.com",
    apex: true,
    dnsRecord: {
      type: "A",
      name: "example.com",
      value: "172.67.146.167",
      values: ["172.67.146.167", "104.21.57.150"],
    },
    www: {
      hostname: "www.example.com",
      apex: false,
      dnsRecord: {
        type: "CNAME",
        name: "www.example.com",
        value: "preview-example.afuchat.com",
      },
    },
    ...overrides,
  };
}

test("Copying a root domain aggregates its A addresses and the www CNAME", () => {
  const text = dnsConfigurationText(rootDomain());

  assert.equal(
    text,
    "A @ 172.67.146.167, 104.21.57.150\n" +
      "CNAME www.example.com preview-example.afuchat.com",
  );
});

test("Every address of an A record is copied, not just the first", () => {
  assert.deepEqual(dnsRecordValues(rootDomain()), ["172.67.146.167", "104.21.57.150"]);
});

test("A record with a single value still copies that value", () => {
  const domain = rootDomain({
    dnsRecord: { type: "A", name: "example.com", value: "172.67.146.167", values: [] },
  });

  assert.deepEqual(dnsRecordValues(domain), ["172.67.146.167"]);
  assert.equal(dnsConfigurationText(domain).split("\n")[0], "A @ 172.67.146.167");
});

test("A root domain without www copies only its own record", () => {
  const text = dnsConfigurationText(rootDomain({ www: null }));

  assert.equal(text, "A @ 172.67.146.167, 104.21.57.150");
  assert.equal(text.includes("CNAME"), false);
});

test("A subdomain keeps its full name and copies as a CNAME", () => {
  const text = dnsConfigurationText({
    hostname: "www.example.com",
    apex: false,
    dnsRecord: { type: "CNAME", name: "www.example.com", value: "preview-example.afuchat.com" },
    www: null,
  });

  assert.equal(text, "CNAME www.example.com preview-example.afuchat.com");
});

test("The root record is listed before its www record", () => {
  const lines = dnsConfigurationText(rootDomain()).split("\n");

  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith("A @ "));
  assert.ok(lines[1].startsWith("CNAME www.example.com "));
});
