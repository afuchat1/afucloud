-- Organization-wide permissions.
--
-- A member's access is a list of capabilities instead of a fixed role, so an
-- organization owner decides exactly which parts of the platform a teammate can
-- change: organization settings, members, billing, hosting, cloud products and
-- developer keys. Reading stays available to every member; permissions decide
-- what a member may change. Owners always hold every permission.
--
-- Safe to run repeatedly against an existing Supabase database.
ALTER TABLE afucloud.organization_members
  ADD COLUMN IF NOT EXISTS permissions jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Owners and admins keep the management access they had before permissions
-- existed; plain members keep read-only access.
UPDATE afucloud.organization_members
   SET permissions = '["organization.settings","organization.members","organization.billing","hosting.projects","hosting.deploy","hosting.domains","hosting.environment","hosting.github","cloud.projects","cloud.storage","developer.keys"]'::jsonb
 WHERE role = 'owner'
   AND permissions = '[]'::jsonb;

UPDATE afucloud.organization_members
   SET permissions = '["organization.settings","organization.members","hosting.projects","hosting.deploy","hosting.domains","hosting.environment","hosting.github","cloud.projects","cloud.storage","developer.keys"]'::jsonb
 WHERE role = 'admin'
   AND permissions = '[]'::jsonb;
