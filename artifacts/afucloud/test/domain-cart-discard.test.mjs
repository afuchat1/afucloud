import assert from "node:assert/strict";
import test from "node:test";

import { withoutCartDomains } from "../src/lib/domain-cart.ts";

function cart() {
  return [
    { domainName: "afuchat.org", retailPrice: 10.2, renewalRetailPrice: 10.2, currency: "USD" },
    { domainName: "afuchat.net", retailPrice: 14.23, renewalRetailPrice: 14.23, currency: "USD" },
  ];
}

test("a discarded reservation leaves the cart", () => {
  const next = withoutCartDomains(cart(), ["afuchat.org"]);

  assert.deepEqual(next.map(item => item.domainName), ["afuchat.net"]);
});

test("discarding every reservation empties the cart", () => {
  const items = cart();

  assert.deepEqual(withoutCartDomains(items, items.map(item => item.domainName)), []);
});

test("the cart is untouched when nothing was discarded", () => {
  const items = cart();

  assert.deepEqual(withoutCartDomains(items, []), items);
});
