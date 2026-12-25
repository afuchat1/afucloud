import assert from "node:assert/strict";
import test from "node:test";

import {
  apexWwwRedirectRule,
  hasApexWwwRedirect,
  redirectRuleDescription,
  withApexWwwRedirect,
  withoutApexWwwRedirect,
} from "../src/lib/hosting-redirect-rules.ts";

const otherRule = {
  action: "redirect",
  expression: 'http.host eq "shop.example.net"',
  description: "Customer rule",
  enabled: true,
};

test("A root domain forwards to its www host with a permanent redirect", () => {
  const rule = apexWwwRedirectRule("example.com");
  assert.equal(rule.action, "redirect");
  assert.equal(rule.expression, 'http.host eq "example.com"');
  assert.equal(rule.description, redirectRuleDescription("example.com"));
  assert.equal(rule.action_parameters.from_value.status_code, 301);
  assert.equal(rule.action_parameters.from_value.preserve_query_string, true);
  assert.equal(
    rule.action_parameters.from_value.target_url.expression,
    'concat("https://www.", http.host, http.request.uri.path)',
  );
});

test("Rules already in the zone survive and the site's rule is added once", () => {
  const added = withApexWwwRedirect([otherRule], "example.com");
  assert.deepEqual(added.map(rule => rule.description), [
    "Customer rule",
    redirectRuleDescription("example.com"),
  ]);
  assert.equal(hasApexWwwRedirect(added, "example.com"), true);

  const again = withApexWwwRedirect(added, "example.com");
  assert.equal(again.length, 2, "adding the same domain twice keeps one rule");
});

test("Removing a site's redirect leaves the zone's other rules alone", () => {
  const rules = withApexWwwRedirect([otherRule], "example.com");
  const remaining = withoutApexWwwRedirect(rules, "example.com");
  assert.deepEqual(remaining.map(rule => rule.description), ["Customer rule"]);
  assert.equal(hasApexWwwRedirect(remaining, "example.com"), false);
});

test("Another site's www forwarding is untouched", () => {
  const rules = withApexWwwRedirect([otherRule], "example.com");
  assert.equal(hasApexWwwRedirect(rules, "other.com"), false);
  assert.equal(withoutApexWwwRedirect(rules, "other.com").length, 2);
});
