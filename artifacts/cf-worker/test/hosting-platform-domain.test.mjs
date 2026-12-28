import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  AFUCLOUD_SITE_DOMAIN,
  platformSiteHostname,
  platformSiteUrl,
  siteAddressHostname,
  siteAddressName,
} from "@workspace/hosting-core";
import { platformHostingTarget } from "../src/lib/hosting-dns.ts";

test("A site is published on the AfuCloud domain, never the hosting provider", () => {
  assert.equal(AFUCLOUD_SITE_DOMAIN, "afuchat.com");
  assert.equal(
    platformSiteHostname("afu-amkaweesi-2cbeb7-5ro9plct3f"),
    "preview-amkaweesi-2cbeb7-5ro9plct3f.afuchat.com",
  );
  assert.equal(
    platformSiteUrl("afu-amkaweesi-2cbeb7-5ro9plct3f"),
    "https://preview-amkaweesi-2cbeb7-5ro9plct3f.afuchat.com",
  );
});

test("A project name without the internal prefix keeps its own label", () => {
  assert.equal(platformSiteHostname("amkaweesi"), "preview-amkaweesi.afuchat.com");
});

test("A site's readable address comes from its name, not the provider project", () => {
  assert.equal(siteAddressName("Amkaweesi"), "preview-amkaweesi");
  assert.equal(siteAddressHostname("Mommy yo"), "preview-mommy-yo.afuchat.com");
  assert.equal(siteAddressName("  "), "preview-site");
  // A descriptive name is kept whole; only a very long one is cut, and never so
  // far that a collision suffix and the domain no longer fit.
  assert.equal(siteAddressHostname("ngabo-mindset-ministry"), "preview-ngabo-mindset-ministry.afuchat.com");
  assert.equal(siteAddressName("a".repeat(60)), `preview-${"a".repeat(40)}`);
});

test("The address stored on the site wins over the provider project name", () => {
  assert.equal(
    platformHostingTarget({}, "afu-honeybee-f6bb98-c5m3jfq7qh", "preview-honeybee.afuchat.com"),
    "preview-honeybee.afuchat.com",
  );
  // A site that has no stored address keeps the one it was published on.
  assert.equal(
    platformHostingTarget({}, "afu-honeybee-f6bb98-c5m3jfq7qh"),
    "preview-honeybee-f6bb98-c5m3jfq7qh.afuchat.com",
  );
});

test("The Worker publishes sites on afuchat.com", () => {
  const config = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /^AFU_HOSTING_CNAME_DOMAIN = "afuchat\.com"$/m);
  assert.doesNotMatch(config, /afucloud\.(?:com|dev|io|app|net|org)/i);
});
