import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import domainRoutes from "../src/routes/domains.ts";
import { cloudflareDnsRoutes } from "../src/routes/cloudflare.ts";

/**
 * AfuCloud's custom-domain DNS runs on the platform Cloudflare token. A token
 * that can list zones but not read or write their records makes "Configure DNS"
 * and the DNS records page fail, so the deployment notes have to say which
 * scopes the token needs.
 */
test("The platform token documents the scopes custom-domain DNS needs", () => {
  const config = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  const tokenNotes = config.slice(config.indexOf("CLOUDFLARE_API_TOKEN      —"));
  const block = tokenNotes.slice(0, tokenNotes.indexOf("CLOUDFLARE_R2_SECRET_ACCESS_KEY"));
  assert.match(block, /Pages Write/);
  assert.match(block, /Zone:Read/);
  assert.match(block, /DNS:Read\/Edit/);
});

test("The dashboard keeps both DNS entry points the failure comes from", () => {
  const domainSignatures = domainRoutes.routes.map(route => `${route.method} ${route.path}`);
  assert.ok(domainSignatures.includes("POST /:id/configure"), "one-click DNS for a domain AfuCloud holds");

  const dnsSignatures = cloudflareDnsRoutes.routes.map(route => `${route.method} ${route.path}`);
  assert.ok(dnsSignatures.includes("GET /:domainId/dns-records"), "the DNS records page");
  assert.ok(dnsSignatures.includes("POST /:domainId/auto-configure"), "the connected-Cloudflare path");
});

test("A DNS credential that cannot read a zone is named, not retried blindly", () => {
  const source = readFileSync(new URL("../src/routes/cloudflare.ts", import.meta.url), "utf8");
  assert.match(source, /cloudflare\.dns\.platform_credential_denied/);
  assert.match(source, /Add the TXT record shown on the domain page/);

  const domainSource = readFileSync(new URL("../src/routes/domains.ts", import.meta.url), "utf8");
  assert.match(domainSource, /AfuCloud's DNS credential cannot change records for/);
});
