import assert from "node:assert/strict";
import test from "node:test";

const { formatRegistrantPhone } = await import("../src/lib/phone.ts");

test("a number typed with its calling code gains the dot the registrar wants", () => {
  assert.equal(formatRegistrantPhone("+256700000000", "UG"), "+256.700000000");
});

test("a national number with a trunk zero becomes the dotted international form", () => {
  assert.equal(formatRegistrantPhone("0700000000", "UG"), "+256.700000000");
});

test("the country decides how long the calling code is", () => {
  assert.equal(formatRegistrantPhone("+442071234567", "GB"), "+44.2071234567");
  assert.equal(formatRegistrantPhone("+12025550100", "US"), "+1.2025550100");
});

test("a dot typed by hand keeps the split the person chose", () => {
  assert.equal(formatRegistrantPhone("+1.202.555.0100", "UG"), "+1.2025550100");
});

test("an unfinished number keeps the characters typed so far", () => {
  assert.equal(formatRegistrantPhone("+256", "UG"), "+256");
  assert.equal(formatRegistrantPhone("+2567", "UG"), "+256.7");
  assert.equal(formatRegistrantPhone("+", "UG"), "+");
  assert.equal(formatRegistrantPhone("", "UG"), "");
});

test("a known country is not needed to keep the digits", () => {
  assert.equal(formatRegistrantPhone("+256700000000", ""), "+256.700000000");
});
