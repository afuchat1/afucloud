-- Cloud resources belong to an organization, not to one account.
--
-- Image projects, storage containers and API tokens used to belong to the
-- person who created them, so a teammate could never work on them no matter
-- what their organization granted. They now belong to the organization the
-- person was acting in; `user_id` stays as the record of who created the row.
-- The API keys and webhooks of a project follow the project, so they need no
-- column of their own.
--
-- Safe to run repeatedly against an existing Supabase database.

ALTER TABLE afucloud.projects
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES afucloud.organizations(id) ON DELETE CASCADE;
ALTER TABLE afucloud.storage_containers
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES afucloud.organizations(id) ON DELETE CASCADE;
ALTER TABLE afucloud.personal_tokens
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES afucloud.organizations(id) ON DELETE CASCADE;

-- Backfill: every creator of cloud resources becomes the owner of a tenant
-- (the same tenant hosting data uses), and the rows move into it.
DO $$
DECLARE
  owner record;
  tenant_id uuid;
  tenant_slug text;
  tenant_name text;
BEGIN
  FOR owner IN
    SELECT DISTINCT user_id FROM (
      SELECT user_id FROM afucloud.projects
      UNION SELECT user_id FROM afucloud.storage_containers
      UNION SELECT user_id FROM afucloud.personal_tokens
    ) owners
  LOOP
    tenant_slug := left('tenant-' || replace(owner.user_id::text, '-', ''), 60);
    -- The name check rejects an empty string, so a blank profile field falls
    -- through to the next source instead of winning the COALESCE.
    SELECT COALESCE(
             NULLIF(btrim(p.full_name), ''),
             NULLIF(btrim(p.name), ''),
             NULLIF(btrim(p.email), ''),
             NULLIF(btrim(u.email), ''),
             'Workspace'
           )
      INTO tenant_name
      FROM auth.users u
      LEFT JOIN accounts.profiles p ON p.user_id = u.id
      WHERE u.id = owner.user_id;

    INSERT INTO afucloud.organizations (name, slug, created_by)
    VALUES (left(COALESCE(tenant_name, 'Workspace'), 80), tenant_slug, owner.user_id)
    ON CONFLICT (slug) DO UPDATE SET updated_at = now()
    RETURNING id INTO tenant_id;

    IF tenant_id IS NULL THEN
      SELECT id INTO tenant_id FROM afucloud.organizations WHERE slug = tenant_slug;
    END IF;

    INSERT INTO afucloud.organization_members (organization_id, user_id, role, permissions)
    VALUES (
      tenant_id,
      owner.user_id,
      'owner',
      '["organization.settings","organization.members","organization.billing","hosting.projects","hosting.deploy","hosting.domains","hosting.environment","hosting.github","cloud.projects","cloud.storage","developer.keys"]'::jsonb
    )
    ON CONFLICT DO NOTHING;

    UPDATE afucloud.projects SET organization_id = tenant_id
      WHERE user_id = owner.user_id AND organization_id IS NULL;
    UPDATE afucloud.storage_containers SET organization_id = tenant_id
      WHERE user_id = owner.user_id AND organization_id IS NULL;
    UPDATE afucloud.personal_tokens SET organization_id = tenant_id
      WHERE user_id = owner.user_id AND organization_id IS NULL;
  END LOOP;
END $$;

ALTER TABLE afucloud.projects ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE afucloud.storage_containers ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE afucloud.personal_tokens ALTER COLUMN organization_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS projects_organization_idx
  ON afucloud.projects (organization_id);
CREATE INDEX IF NOT EXISTS storage_containers_organization_idx
  ON afucloud.storage_containers (organization_id);
CREATE INDEX IF NOT EXISTS personal_tokens_organization_idx
  ON afucloud.personal_tokens (organization_id);

-- A container name is unique inside an organization, not per person.
ALTER TABLE afucloud.storage_containers DROP CONSTRAINT IF EXISTS storage_containers_user_slug_unique;
CREATE UNIQUE INDEX IF NOT EXISTS storage_containers_organization_slug_unique
  ON afucloud.storage_containers (organization_id, slug);
