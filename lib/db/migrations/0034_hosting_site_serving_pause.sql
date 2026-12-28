-- A paused site stops serving, so the dashboard records when its provider
-- project was replaced by the paused page. Enforcement takes down a paused site
-- that has not been taken down yet, which covers sites paused before this
-- existed and a provider call that failed at pause time.
ALTER TABLE afucloud.hosting_projects
  ADD COLUMN IF NOT EXISTS serving_paused_at timestamp with time zone;
