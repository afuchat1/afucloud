-- AfuCloud-owned password reset links. AfuChat's own reset flow keeps using
-- Supabase Auth's mailer; these rows only ever back AfuCloud's emails.
-- Safe to run repeatedly against an existing Supabase database.
CREATE TABLE IF NOT EXISTS afucloud.password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  requested_ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS password_reset_tokens_user_id_idx
  ON afucloud.password_reset_tokens (user_id);

ALTER TABLE afucloud.password_reset_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE afucloud.password_reset_tokens FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE afucloud.password_reset_tokens TO service_role;

-- Allow the AfuCloud password reset email through the outbox template check.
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
    'new_login_ip',
    'password_reset'
  ));
