-- Allow the AfuCloud new-IP sign-in alert through the outbox template check.
ALTER TABLE afucloud.email_outbox DROP CONSTRAINT IF EXISTS email_outbox_template_key_check;

ALTER TABLE afucloud.email_outbox ADD CONSTRAINT email_outbox_template_key_check
  CHECK (template_key IN (
    'welcome',
    'domain_verified',
    'domain_registered',
    'domain_registration_review',
    'domain_registration_refunded',
    'domain_expiry_reminder',
    'domain_expired',
    'new_login_ip'
  ));
