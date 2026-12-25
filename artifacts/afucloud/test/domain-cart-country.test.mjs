import assert from "node:assert/strict";
import test from "node:test";

// The helpers read localStorage, so a small in-memory stand-in stands in for it.
const store = new Map();
globalThis.window = {
  localStorage: {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  },
};

const { rememberCountryCode, rememberedCountryCode } = await import("../src/lib/domain-cart.ts");

test("nothing is remembered before a code is entered", () => {
  store.clear();

  assert.equal(rememberedCountryCode(), "");
});

test("a two-letter code is remembered for the next checkout", () => {
  store.clear();
  rememberCountryCode("ug");

  assert.equal(rememberedCountryCode(), "UG");
});

test("a longer value is not remembered as a country code", () => {
  store.clear();
  rememberCountryCode("UGANDA");

  assert.equal(rememberedCountryCode(), "");
});
