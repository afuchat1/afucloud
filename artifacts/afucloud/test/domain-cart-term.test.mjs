import assert from "node:assert/strict";
import test from "node:test";

import { cartItemTermPrice, cartTermTotal } from "../src/lib/domain-cart.ts";

const items = [
  { domainName: "afuchat.org", retailPrice: 10.2, renewalRetailPrice: 13.44, currency: "USD" },
  { domainName: "afuchat.net", retailPrice: 14.23, renewalRetailPrice: 14.23, currency: "USD" },
];

test("one year costs the first-year price", () => {
  assert.equal(cartItemTermPrice(items[0], 1), 10.2);
  assert.equal(cartTermTotal(items, 1), 24.43);
});

test("every further year is billed at the renewal price", () => {
  assert.equal(cartItemTermPrice(items[0], 3), 37.08);
  assert.equal(cartTermTotal(items, 3), 79.77);
});

test("a missing renewal price falls back to the first-year price", () => {
  const item = { domainName: "afuchat.dev", retailPrice: 9.84, renewalRetailPrice: null, currency: "USD" };

  assert.equal(cartItemTermPrice(item, 2), 19.68);
});
