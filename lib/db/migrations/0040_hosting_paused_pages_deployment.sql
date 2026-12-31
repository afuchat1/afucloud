-- A paused Pages site is replaced by a deployment that carries the paused page,
-- so a resume has to roll back to the deployment that was live before it. The
-- paused deployment is recorded when it is created, so a resume never mistakes
-- the paused page for the site however many pauses a site has had.
ALTER TABLE afucloud.hosting_projects
  ADD COLUMN IF NOT EXISTS paused_pages_deployment_id text;
