-- A GitHub App installation used to belong to exactly one AfuCloud
-- organization: the unique index on installation_id alone made any other
-- organization's attempt fail with "This installation belongs to another
-- AfuCloud account". One installation (for example an account whose owner also
-- works inside a second AfuCloud organization) must be linkable by several
-- organizations, so the uniqueness moves to the pair. Webhook deliveries look
-- rows up by installation_id alone, which gets its own plain index.
-- Additive only: safe to run repeatedly against an existing database.
-- The single-column uniqueness exists as a drizzle index named
-- github_installations_installation_id_unique and, in the live schema, as a
-- UNIQUE constraint named github_installations_installation_id_key (which owns
-- an index of the same name, so the constraint is what has to go).
DROP INDEX IF EXISTS afucloud.github_installations_installation_id_unique;
ALTER TABLE afucloud.github_installations
  DROP CONSTRAINT IF EXISTS github_installations_installation_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS github_installations_org_installation_unique
  ON afucloud.github_installations (organization_id, installation_id);

CREATE INDEX IF NOT EXISTS github_installations_installation_id_idx
  ON afucloud.github_installations (installation_id);
