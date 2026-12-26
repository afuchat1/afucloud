-- Plan-based project pausing. A paused project keeps its data but refuses
-- every request made with its API keys, so a lapsed subscription or an account
-- over its plan's allowance stops serving instead of silently over-serving.
-- Safe to run repeatedly against an existing Supabase database.
ALTER TABLE afucloud.projects ADD COLUMN IF NOT EXISTS paused_at timestamp with time zone;
ALTER TABLE afucloud.projects ADD COLUMN IF NOT EXISTS pause_reason text;

CREATE INDEX IF NOT EXISTS projects_paused_at_idx ON afucloud.projects (paused_at);
