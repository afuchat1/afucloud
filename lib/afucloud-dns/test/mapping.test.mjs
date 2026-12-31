import { test } from "node:test";
import assert from "node:assert/strict";
import {
  afuNameservers,
  afuDnsConfigured,
  fromZoneContent,
  toZoneContent,
  DEFAULT_AFU_NAMESERVERS,
} from "../src/index.ts";

test("AfuCloud assigns its own nameservers by default", () => {
  assert.deepEqual(afuNameservers({}), DEFAULT_AFU_NAMESERVERS);
  assert.deepEqual(afuNameservers({ AFU_DNS_NAMESERVERS: "ns1.afuchat.com, ns2.afuchat.com." }),
    ["ns1.afuchat.com", "ns2.afuchat.com"]);
  // A malformed list falls back to the platform pair rather than an empty zone.
  assert.deepEqual(afuNameservers({ AFU_DNS_NAMESERVERS: "nonsense" }), DEFAULT_AFU_NAMESERVERS);
});

test("the DNS backend is only configured with both a URL and a key", () => {
  assert.equal(afuDnsConfigured({}), false);
  assert.equal(afuDnsConfigured({ AFU_DNS_API_URL: "https://dns.example" }), false);
  assert.equal(afuDnsConfigured({ AFU_DNS_API_KEY: "secret" }), false);
  assert.equal(afuDnsConfigured({ AFU_DNS_API_URL: "https://dns.example", AFU_DNS_API_KEY: "secret" }), true);
});

test("record content is written the way an authoritative zone expects it", () => {
  assert.equal(toZoneContent({ type: "A", name: "www.example.com", content: "203.0.113.10" }), "203.0.113.10");
  assert.equal(toZoneContent({ type: "CNAME", name: "www.example.com", content: "target.example.com" }),
    "target.example.com.");
  assert.equal(toZoneContent({ type: "NS", name: "example.com", content: "ns1.other.net" }), "ns1.other.net.");
  assert.equal(toZoneContent({ type: "MX", name: "example.com", content: "mail.example.com", priority: 10 }),
    "10 mail.example.com.");
  assert.equal(toZoneContent({ type: "TXT", name: "example.com", content: "hello world" }), '"hello world"');
  assert.equal(toZoneContent({ type: "SRV", name: "_sip._tcp.example.com", content: "10 5 5060 sip.example.com" }),
    "10 5 5060 sip.example.com.");
});

test("zone content is read back into the dashboard's record shape", () => {
  assert.deepEqual(fromZoneContent("MX", "10 mail.example.com."), { content: "mail.example.com", priority: 10 });
  assert.deepEqual(fromZoneContent("TXT", '"hello world"'), { content: "hello world", priority: null });
  assert.deepEqual(fromZoneContent("CNAME", "target.example.com."), { content: "target.example.com", priority: null });
  assert.deepEqual(fromZoneContent("A", "203.0.113.10"), { content: "203.0.113.10", priority: null });
  // A round trip through the zone keeps the record the customer typed.
  const mx = { type: "MX", name: "example.com", content: "mail.example.com", priority: 5 };
  assert.deepEqual(fromZoneContent("MX", toZoneContent(mx)), { content: "mail.example.com", priority: 5 });
});
