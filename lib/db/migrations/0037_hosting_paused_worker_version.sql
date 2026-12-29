-- A paused Worker site keeps its hostnames and serves the paused page from its
-- own Worker, so resuming has to put back the version that was live before the
-- pause. The version is recorded when the pause replaces it, so a resume deploys
-- exactly that one however many paused pages have been uploaded since.
ALTER TABLE afucloud.hosting_projects
  ADD COLUMN IF NOT EXISTS paused_worker_version_id text;
