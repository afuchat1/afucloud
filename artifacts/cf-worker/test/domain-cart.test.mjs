import assert from "node:assert/strict";
import test from "node:test";
import { cartDomainNames, cartPlanTitle, cartTotal, MAX_CART_DOMAINS } from "../src/lib/domain-cart.ts";

const normalize = (value) => (typeof value === "string" ? value.trim().toLowerCase() : "");

test("cart domain names are trimmed, deduplicated and kept in the picked order", () => {
  assert.deepEqual(
    cartDomainNames([" MyBrand.com ", "shop.ug", "mybrand.com", ""], normalize),
    ["mybrand.com", "shop.ug"],
  );
});

test("cart domain names ignore anything that is not a list of strings", () => {
  assert.deepEqual(cartDomainNames(undefined, normalize), []);
  assert.deepEqual(cartDomainNames("mybrand.com", normalize), []);
  assert.deepEqual(cartDomainNames([42, null, "a.io"], normalize), ["a.io"]);
});

test("cart total sums the line prices and rounds once at the end", () => {
  assert.equal(cartTotal([14.99, 16.99, 10]), 41.98);
  assert.equal(cartTotal([0.1, 0.2]), 0.3);
  assert.equal(cartTotal([]), 0);
});

test("cart total skips prices the provider did not return", () => {
  assert.equal(cartTotal([14.99, null, undefined, Number.NaN]), 14.99);
});

test("the cart plan title reflects how many domains are paid for", () => {
  assert.equal(cartPlanTitle(1), "Domain registration: 1 domain");
  assert.equal(cartPlanTitle(3), "Domain registration: 3 domains");
});

test("a cart stays within the provider's checkout limit", () => {
  assert.equal(MAX_CART_DOMAINS, 10);
});
