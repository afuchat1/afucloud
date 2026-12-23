import assert from "node:assert/strict";
import test from "node:test";
import { providerFromNameservers } from "../src/lib/domain-provider.ts";

test("Cloudflare nameservers are detected so AfuCloud can offer authorization", () => {
  const info = providerFromNameservers(["ada.ns.cloudflare.com.", "bob.ns.cloudflare.com."]);
  assert.equal(info.kind, "cloudflare");
  assert.equal(info.name, "Cloudflare");
  assert.deepEqual(info.nameservers, ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"]);
});

test("Any nameservers under cloudflare.com mean Cloudflare DNS", () => {
  const info = providerFromNameservers(["ns3.cloudflare.com", "ns4.cloudflare.com"]);
  assert.equal(info.kind, "cloudflare");
  assert.equal(info.name, "Cloudflare");
});

test("Known providers are named from their nameservers", () => {
  assert.equal(providerFromNameservers(["dns1.registrar-servers.com"]).name, "Namecheap");
  assert.equal(providerFromNameservers(["ns1.domaincontrol.com"]).name, "GoDaddy");
  assert.equal(providerFromNameservers(["ns1.hostinger.com"]).kind, "other");
});

test("An unknown provider is named after its nameserver domain", () => {
  const info = providerFromNameservers(["ns1.example.net", "ns2.example.net"]);
  assert.equal(info.kind, "other");
  assert.equal(info.name, "example.net");
});

test("No nameservers reported means the provider is unknown", () => {
  assert.deepEqual(providerFromNameservers([]), { kind: "other", name: "Unknown", nameservers: [] });
});
