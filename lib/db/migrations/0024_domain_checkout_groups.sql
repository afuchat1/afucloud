-- A domain cart pays for several registrations with one Whop checkout. Every
-- order in the cart stores the same checkout_group_id (the first order's id);
-- only that first order keeps the Whop checkout and payment ids, so the
-- existing one-order-per-checkout and one-order-per-payment uniqueness holds.
-- Additive only: safe to run repeatedly against an existing database.
ALTER TABLE afucloud.domain_registration_orders
  ADD COLUMN IF NOT EXISTS checkout_group_id uuid;

CREATE INDEX IF NOT EXISTS domain_registration_orders_checkout_group_idx
  ON afucloud.domain_registration_orders (checkout_group_id);
