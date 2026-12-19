import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AFUCLOUD_SITE_DOMAIN, platformSiteHostname, platformSiteUrl } from "@workspace/hosting-core";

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

test("The Worker publishes sites on afuchat.com", () => {
  const config = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /^AFU_HOSTING_CNAME_DOMAIN = "afuchat\.com"$/m);
  assert.doesNotMatch(config, /afucloud\.(?:com|dev|io|app|net|org)/i);
});
