import assert from "node:assert/strict";
import test from "node:test";

const { formatRegistrantPhone, phoneForInput, withCountryCallingCode, countryName, COUNTRY_OPTIONS } = await import(
  "../src/lib/phone.ts"
);

test("a number typed with its calling code gains the dot the registrar wants", () => {
  assert.equal(formatRegistrantPhone("+256700000000", "UG"), "+256.700000000");
});

test("a national number with a trunk zero becomes the dotted international form", () => {
  assert.equal(formatRegistrantPhone("0700000000", "UG"), "+256.700000000");
});

test("a national number without a trunk zero uses the chosen country's code", () => {
  assert.equal(formatRegistrantPhone("700000000", "UG"), "+256.700000000");
});

test("the country decides how long the calling code is", () => {
  assert.equal(formatRegistrantPhone("+442071234567", "GB"), "+44.2071234567");
  assert.equal(formatRegistrantPhone("+12025550100", "US"), "+1.2025550100");
});

test("the number's own calling code wins over the chosen country", () => {
  assert.equal(formatRegistrantPhone("+256700000000", "US"), "+256.700000000");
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

test("the field shows the calling code and the digits with no dot", () => {
  assert.equal(phoneForInput("+256.700000000", "UG"), "+256700000000");
  assert.equal(phoneForInput("0700000000", "UG"), "+256700000000");
  assert.equal(phoneForInput("+2567", "UG"), "+2567");
  assert.equal(phoneForInput("", "UG"), "");
});

test("choosing another country moves the number to its calling code", () => {
  assert.equal(withCountryCallingCode("+256700000000", "KE", "UG"), "+254700000000");
  assert.equal(withCountryCallingCode("+256.700000000", "KE", "UG"), "+254700000000");
  assert.equal(withCountryCallingCode("0700000000", "KE", "UG"), "+254700000000");
  assert.equal(withCountryCallingCode("+442071234567", "UG", "GB"), "+2562071234567");
});

test("a number moved to another country keeps no dot for typing", () => {
  assert.ok(!withCountryCallingCode("+256700000000", "KE", "UG").includes("."));
});

test("choosing a country with no number yet just writes its calling code", () => {
  assert.equal(withCountryCallingCode("", "KE"), "+254");
  assert.equal(withCountryCallingCode("+", "KE"), "+254");
});

test("an unknown country leaves the number alone", () => {
  assert.equal(withCountryCallingCode("+256700000000", ""), "+256700000000");
});

test("the country list carries names and calling codes", () => {
  assert.equal(countryName("UG"), "Uganda");
  const uganda = COUNTRY_OPTIONS.find(country => country.code === "UG");
  assert.deepEqual(uganda, { code: "UG", name: "Uganda", callingCode: "256" });
  assert.ok(COUNTRY_OPTIONS.length > 200);
});
