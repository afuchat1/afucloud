-- Multi-tenant hosting: every hosting resource belongs to an organization
-- (tenant) with members and roles, instead of a single personal account.
CREATE SCHEMA IF NOT EXISTS afucloud;

CREATE TABLE IF NOT EXISTS afucloud.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  slug text NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS afucloud.organization_members (
  organization_id uuid NOT NULL REFERENCES afucloud.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member'
    CHECK (role IN ('owner', 'admin', 'member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX IF NOT EXISTS organization_members_user_idx
  ON afucloud.organization_members(user_id);

-- Tenant ownership for hosting resources. user_id stays as the audit column
-- (who created or connected the resource).
ALTER TABLE afucloud.github_installations
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES afucloud.organizations(id) ON DELETE CASCADE;
ALTER TABLE afucloud.hosting_projects
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES afucloud.organizations(id) ON DELETE CASCADE;
ALTER TABLE afucloud.hosting_deployments
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES afucloud.organizations(id) ON DELETE CASCADE;
ALTER TABLE afucloud.hosting_environment_variables
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES afucloud.organizations(id) ON DELETE CASCADE;
ALTER TABLE afucloud.hosting_domains
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES afucloud.organizations(id) ON DELETE CASCADE;
ALTER TABLE afucloud.hosting_oauth_states
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES afucloud.organizations(id) ON DELETE CASCADE;
ALTER TABLE afucloud.cloudflare_connections
  ADD COLUMN IF NOT EXISTS organization_id uuid REFERENCES afucloud.organizations(id) ON DELETE CASCADE;

-- Backfill: every existing owner of hosting data becomes the owner of a tenant.
DO $$
DECLARE
  owner record;
  tenant_id uuid;
  tenant_slug text;
  tenant_name text;
BEGIN
  FOR owner IN
    SELECT DISTINCT user_id FROM (
      SELECT user_id FROM afucloud.hosting_projects
      UNION SELECT user_id FROM afucloud.github_installations
      UNION SELECT user_id FROM afucloud.hosting_deployments
      UNION SELECT user_id FROM afucloud.hosting_environment_variables
      UNION SELECT user_id FROM afucloud.hosting_domains
    ) owners
  LOOP
    tenant_slug := left('tenant-' || replace(owner.user_id::text, '-', ''), 60);
    SELECT COALESCE(p.full_name, p.name, p.email, u.email, 'Workspace')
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

    INSERT INTO afucloud.organization_members (organization_id, user_id, role)
    VALUES (tenant_id, owner.user_id, 'owner')
    ON CONFLICT DO NOTHING;

    UPDATE afucloud.github_installations SET organization_id = tenant_id
      WHERE user_id = owner.user_id AND organization_id IS NULL;
    UPDATE afucloud.hosting_projects SET organization_id = tenant_id
      WHERE user_id = owner.user_id AND organization_id IS NULL;
    UPDATE afucloud.hosting_deployments SET organization_id = tenant_id
      WHERE user_id = owner.user_id AND organization_id IS NULL;
    UPDATE afucloud.hosting_environment_variables SET organization_id = tenant_id
      WHERE user_id = owner.user_id AND organization_id IS NULL;
    UPDATE afucloud.hosting_domains SET organization_id = tenant_id
      WHERE user_id = owner.user_id AND organization_id IS NULL;
  END LOOP;
END $$;

ALTER TABLE afucloud.github_installations ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE afucloud.hosting_projects ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE afucloud.hosting_deployments ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE afucloud.hosting_environment_variables ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE afucloud.hosting_domains ALTER COLUMN organization_id SET NOT NULL;

-- Slugs are unique inside a tenant, not per person.
ALTER TABLE afucloud.hosting_projects DROP CONSTRAINT IF EXISTS hosting_projects_owner_slug_unique;
CREATE UNIQUE INDEX IF NOT EXISTS hosting_projects_organization_slug_unique
  ON afucloud.hosting_projects(organization_id, slug);

CREATE INDEX IF NOT EXISTS github_installations_organization_idx
  ON afucloud.github_installations(organization_id);
CREATE INDEX IF NOT EXISTS hosting_projects_organization_idx
  ON afucloud.hosting_projects(organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS hosting_deployments_organization_idx
  ON afucloud.hosting_deployments(organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS hosting_environment_variables_organization_idx
  ON afucloud.hosting_environment_variables(organization_id);
CREATE INDEX IF NOT EXISTS hosting_domains_organization_idx
  ON afucloud.hosting_domains(organization_id);

-- A tenant keeps its own Cloudflare authorization; a person's own connection
-- (used by the domain features) stays separate, so both can coexist.
ALTER TABLE afucloud.cloudflare_connections
  DROP CONSTRAINT IF EXISTS cloudflare_connections_user_unique;
DROP INDEX IF EXISTS afucloud.cloudflare_connections_user_unique;
CREATE UNIQUE INDEX IF NOT EXISTS cloudflare_connections_user_unique
  ON afucloud.cloudflare_connections(user_id) WHERE organization_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS cloudflare_connections_organization_unique
  ON afucloud.cloudflare_connections(organization_id) WHERE organization_id IS NOT NULL;

-- Tenants and their members are service-role only, like every other AfuCloud
-- table: no anon/authenticated access, RLS on for parity with the schema.
ALTER TABLE afucloud.organizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE afucloud.organizations FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE afucloud.organizations TO service_role;

ALTER TABLE afucloud.organization_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE afucloud.organization_members FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE afucloud.organization_members TO service_role;
