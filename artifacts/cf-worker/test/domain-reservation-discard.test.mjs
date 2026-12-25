import assert from "node:assert/strict";
import test from "node:test";

import registrations, { isDiscardableReservation } from "../src/routes/domain-registrations.ts";

function routeSignatures() {
  return registrations.routes.map(route => `${route.method} ${route.path}`);
}

test("an unpaid reservation can be discarded on its own", () => {
  assert.ok(
    routeSignatures().includes("DELETE /orders/:orderId"),
    "the dashboard discards a single reservation through this route",
  );
});

test("every unpaid reservation can be discarded at once", () => {
  assert.ok(
    routeSignatures().includes("DELETE /orders"),
    "wiping the whole cart needs one request, not one per domain",
  );
});

test("an unpaid reservation is discardable", () => {
  assert.equal(isDiscardableReservation("pending_payment"), true);
  assert.equal(isDiscardableReservation("creating_checkout"), true);
});

test("an order that is paid for, being registered, or already cancelled is not discardable", () => {
  assert.equal(isDiscardableReservation("paid"), false);
  assert.equal(isDiscardableReservation("registering"), false);
  assert.equal(isDiscardableReservation("registered"), false);
  assert.equal(isDiscardableReservation("cancelled"), false);
  assert.equal(isDiscardableReservation(undefined), false);
});
