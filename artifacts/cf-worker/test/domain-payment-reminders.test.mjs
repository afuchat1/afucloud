import assert from "node:assert/strict";
import test from "node:test";
import { PAYMENT_WINDOW_DAYS, runDomainPaymentSweep } from "../src/routes/domain-registrations.ts";
import { renderTransactionalEmail } from "../src/lib/transactional-email.ts";

const DAY = 24 * 60 * 60 * 1000;

function order(overrides = {}) {
  return {
    id: "order-1",
    user_id: "user-1",
    hostname: "mybrand.com",
    status: "pending_payment",
    checkout_group_id: null,
    whop_checkout_configuration_id: "ch_1",
    whop_plan_id: "plan_1",
    whop_purchase_url: "https://whop.com/checkout/ch_1",
    currency: "USD",
    retail_price: "14.99",
    created_at: new Date(Date.now() - 4 * DAY).toISOString(),
    ...overrides,
  };
}

function fakeDb(orders) {
  const state = { updates: [], emails: [] };
  return {
    state,
    async listPendingPaymentOrdersBefore() {
      return orders;
    },
    async updateDomainRegistrationOrder(id, userId, data, expectedStatus) {
      state.updates.push({ id, userId, data, expectedStatus });
      return { id, ...data };
    },
    async getDomainRegistrationOrder() {
      return null;
    },
    async getUserById() {
      return { email: "person@example.com", email_verified: true, name: "Person" };
    },
    async enqueueEmailOutbox(message) {
      state.emails.push(message);
      return message;
    },
  };
}

function env() {
  return { WHOP_API_KEY: "test-key", WHOP_COMPANY_ID: "biz_1", WHOP_PRODUCT_ID: "prod_1" };
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const noPayments = async () => jsonResponse({ data: [] });

async function withFetch(handler, run) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test("the payment window is seven days", () => {
  assert.equal(PAYMENT_WINDOW_DAYS, 7);
});

test("a reservation past three days is reminded about and stays reserved", async () => {
  const db = fakeDb([order()]);
  const result = await withFetch(noPayments, () => runDomainPaymentSweep(env(), db));

  assert.equal(result.reminders, 1);
  assert.equal(result.cancelled, 0);
  assert.equal(db.state.updates.length, 0);
  assert.equal(db.state.emails.length, 1);
  assert.equal(db.state.emails[0].template_key, "domain_payment_reminder");
  assert.equal(db.state.emails[0].event_key, "domain-payment-reminder:order-1:3");
  assert.deepEqual(db.state.emails[0].payload.domains, ["mybrand.com"]);
  assert.equal(db.state.emails[0].payload.daysLeft, 3);
});

test("a reservation inside the first three days is left alone", async () => {
  const db = fakeDb([order({ created_at: new Date(Date.now() - 2 * DAY).toISOString() })]);
  const result = await withFetch(noPayments, () => runDomainPaymentSweep(env(), db));

  assert.deepEqual(result, { reminders: 0, cancelled: 0 });
  assert.equal(db.state.updates.length, 0);
  assert.equal(db.state.emails.length, 0);
});

test("an unpaid reservation is cancelled after seven days and the person is told", async () => {
  const db = fakeDb([order({ created_at: new Date(Date.now() - 8 * DAY).toISOString() })]);
  const result = await withFetch(noPayments, () => runDomainPaymentSweep(env(), db));

  assert.equal(result.cancelled, 1);
  assert.equal(db.state.updates.length, 1);
  assert.equal(db.state.updates[0].data.status, "cancelled");
  assert.equal(db.state.updates[0].expectedStatus, "pending_payment");
  assert.equal(db.state.emails.length, 1);
  assert.equal(db.state.emails[0].template_key, "domain_payment_expired");
  assert.equal(db.state.emails[0].event_key, "domain-payment-expired:order-1");
});

test("a payment that arrived is recorded instead of cancelling the reservation", async () => {
  const paid = async () => jsonResponse({
    data: [{
      id: "pay_1",
      checkout_configuration_id: "ch_1",
      plan: { id: "plan_1" },
      company: { id: "biz_1" },
      status: "paid",
      paid_at: new Date().toISOString(),
    }],
  });
  const db = fakeDb([order({ created_at: new Date(Date.now() - 9 * DAY).toISOString() })]);
  const result = await withFetch(paid, () => runDomainPaymentSweep(env(), db));

  assert.equal(result.cancelled, 0);
  assert.equal(result.reminders, 0);
  assert.equal(db.state.emails.length, 0);
  assert.equal(db.state.updates[0].data.status, "paid");
});

test("a cart of several domains is reminded about once, not once per domain", async () => {
  const db = fakeDb([
    order({ id: "a", hostname: "one.com", checkout_group_id: "cart-1" }),
    order({
      id: "b",
      hostname: "two.com",
      checkout_group_id: "cart-1",
      whop_checkout_configuration_id: null,
      whop_plan_id: null,
    }),
  ]);
  const result = await withFetch(noPayments, () => runDomainPaymentSweep(env(), db));

  assert.equal(result.reminders, 1);
  assert.equal(db.state.emails.length, 1);
  assert.equal(db.state.emails[0].event_key, "domain-payment-reminder:cart-1:3");
  assert.deepEqual(db.state.emails[0].payload.domains, ["one.com", "two.com"]);
});

test("a whole cart is cancelled together once the window passes", async () => {
  const createdAt = new Date(Date.now() - 7 * DAY - 60_000).toISOString();
  const db = fakeDb([
    order({ id: "a", hostname: "one.com", checkout_group_id: "cart-1", created_at: createdAt }),
    order({
      id: "b",
      hostname: "two.com",
      checkout_group_id: "cart-1",
      whop_checkout_configuration_id: null,
      whop_plan_id: null,
      created_at: createdAt,
    }),
  ]);
  const result = await withFetch(noPayments, () => runDomainPaymentSweep(env(), db));

  assert.equal(result.cancelled, 1);
  assert.deepEqual(db.state.updates.map(update => update.id), ["a", "b"]);
  assert.ok(db.state.updates.every(update => update.data.status === "cancelled"));
  assert.equal(db.state.emails.length, 1);
  assert.deepEqual(db.state.emails[0].payload.domains, ["one.com", "two.com"]);
});

test("the reminder email links to the hosted checkout", () => {
  const email = renderTransactionalEmail("domain_payment_reminder", {
    domains: ["one.com"],
    purchaseUrl: "https://whop.com/checkout/ch_1",
    daysLeft: 3,
  }, "Person");

  assert.match(email.subject, /Complete payment/);
  assert.match(email.html, /https:\/\/whop\.com\/checkout\/ch_1/);
  assert.match(email.text, /one\.com/);
});

test("a checkout link that is not https falls back to the dashboard", () => {
  const email = renderTransactionalEmail("domain_payment_reminder", {
    domains: ["one.com"],
    purchaseUrl: "javascript:alert(1)",
    daysLeft: 3,
  }, null);

  assert.doesNotMatch(email.html, /javascript:alert/);
  assert.match(email.html, /https:\/\/cloud\.afuchat\.com\/domains/);
});

test("the release email says the domain is available again", () => {
  const email = renderTransactionalEmail("domain_payment_expired", { domains: ["one.com", "two.com"] }, "Person");

  assert.match(email.subject, /cancelled/i);
  assert.match(email.text, /available to anyone again/);
  assert.match(email.text, /one\.com, two\.com/);
});
