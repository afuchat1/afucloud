import assert from "node:assert/strict";
import test from "node:test";

import {
  dnsRecordName,
  dnsRecords,
  dnsRecordTargets,
  dnsRecordValues,
} from "../src/lib/hosting-dns-record.ts";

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

test("A root domain copies only its own A record, one address per line", () => {
  const domain = rootDomain();

  assert.equal(dnsRecordTargets(domain), "172.67.146.167\n104.21.57.150");
  assert.equal(dnsRecordName(domain), "@");
});

test("Every address of an A record is copied, not just the first", () => {
  assert.deepEqual(dnsRecordValues(rootDomain()), ["172.67.146.167", "104.21.57.150"]);
});

test("A record with a single value still copies that value", () => {
  const domain = rootDomain({
    dnsRecord: { type: "A", name: "example.com", value: "172.67.146.167", values: [] },
  });

  assert.equal(dnsRecordTargets(domain), "172.67.146.167");
});

test("The www record copies on its own, with its full name and target", () => {
  const [root, www] = dnsRecords(rootDomain());

  assert.equal(dnsRecordName(www), "www.example.com");
  assert.equal(dnsRecordTargets(www), "preview-example.afuchat.com");
  assert.equal(dnsRecordTargets(root), "172.67.146.167\n104.21.57.150");
});

test("A root domain without www lists only one record", () => {
  assert.equal(dnsRecords(rootDomain({ www: null })).length, 1);
});

test("A subdomain keeps its full name and copies its CNAME target", () => {
  const domain = {
    hostname: "www.example.com",
    apex: false,
    dnsRecord: { type: "CNAME", name: "www.example.com", value: "preview-example.afuchat.com" },
    www: null,
  };

  assert.equal(dnsRecordName(domain), "www.example.com");
  assert.equal(dnsRecordTargets(domain), "preview-example.afuchat.com");
});
