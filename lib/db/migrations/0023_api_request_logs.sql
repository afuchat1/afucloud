-- Request log for developer API credentials, so the dashboard can show how
-- many requests each project API key has served and when it was last used.
-- Safe to run repeatedly against an existing Supabase database.
CREATE TABLE IF NOT EXISTS afucloud.api_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id uuid REFERENCES afucloud.projects(id) ON DELETE CASCADE,
  api_key_id uuid REFERENCES afucloud.api_keys(id) ON DELETE CASCADE,
  method text NOT NULL,
  path text NOT NULL,
  status integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_requests_api_key_created_idx
  ON afucloud.api_requests (api_key_id, created_at DESC);

CREATE INDEX IF NOT EXISTS api_requests_user_created_idx
  ON afucloud.api_requests (user_id, created_at DESC);

ALTER TABLE afucloud.api_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE afucloud.api_requests FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE afucloud.api_requests TO service_role;

-- Legal contact details used as the domain registrant. They live on the shared
-- profile so every AfuCloud product reads the same person, and the domain
-- purchase flow fills registrant details from here instead of asking again.
ALTER TABLE accounts.profiles
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS company text,
  ADD COLUMN IF NOT EXISTS address_street text,
  ADD COLUMN IF NOT EXISTS address_city text,
  ADD COLUMN IF NOT EXISTS address_state text,
  ADD COLUMN IF NOT EXISTS address_postal_code text,
  ADD COLUMN IF NOT EXISTS address_country text;
