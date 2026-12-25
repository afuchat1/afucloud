-- The reservation reminder and release emails were added to the Worker, but the
-- outbox check still only allowed the older template keys, so queueing either of
-- them failed with a constraint violation and no reminder could ever be sent.
-- Safe to run repeatedly against an existing Supabase database.
ALTER TABLE afucloud.email_outbox DROP CONSTRAINT IF EXISTS email_outbox_template_key_check;

ALTER TABLE afucloud.email_outbox ADD CONSTRAINT email_outbox_template_key_check
  CHECK (template_key IN (
    'welcome',
    'domain_verified',
    'domain_registered',
    'domain_registration_review',
    'domain_registration_refunded',
    'domain_payment_reminder',
    'domain_payment_expired',
    'domain_expiry_reminder',
    'domain_expired',
    'new_login_ip',
    'password_reset'
  ));
