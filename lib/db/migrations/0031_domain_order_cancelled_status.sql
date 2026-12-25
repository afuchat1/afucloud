-- A reservation that the person discards, or that is released after seven unpaid
-- days, is marked cancelled. The original status constraint from 0009 predates
-- that state, so the update was rejected and the discard failed.
ALTER TABLE afucloud.domain_registration_orders
  DROP CONSTRAINT IF EXISTS domain_registration_orders_status_check;

ALTER TABLE afucloud.domain_registration_orders
  ADD CONSTRAINT domain_registration_orders_status_check
  CHECK (status IN (
    'creating_checkout', 'pending_payment', 'paid', 'registering',
    'processing', 'registered', 'registration_failed', 'checkout_failed',
    'cancelled', 'refunded', 'manual_review'
  ));
