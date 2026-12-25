-- Plan-based hosted-site pausing. A paused site keeps its repository, builds and
-- domains, but refuses new deployments until it is resumed, so a lapsed
-- subscription or an account over its plan's allowance stops publishing instead
-- of silently over-serving. Safe to run repeatedly against an existing Supabase
-- database.
ALTER TABLE afucloud.hosting_projects ADD COLUMN IF NOT EXISTS paused_at timestamp with time zone;
ALTER TABLE afucloud.hosting_projects ADD COLUMN IF NOT EXISTS pause_reason text;

CREATE INDEX IF NOT EXISTS hosting_projects_paused_at_idx ON afucloud.hosting_projects (paused_at);
