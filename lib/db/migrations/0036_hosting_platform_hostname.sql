-- Every site answers on a readable AfuCloud address, e.g.
-- preview-honeybee.afuchat.com, instead of the provider project name, which
-- carries the organization fragment and a random suffix
-- (afu-honeybee-f6bb98-c5m3jfq7qh) and reads as noise to the person sharing it.
--
-- The address is stored because it has to stay the same for the life of the
-- site, be unique across every account, and be attached to the site's provider
-- project as its own hostname. Sites that already exist keep working on their
-- old address until the readable one is attached, so this only adds.
ALTER TABLE afucloud.hosting_projects ADD COLUMN IF NOT EXISTS platform_hostname text;

-- Existing sites get the readable address their name suggests, numbered when
-- two accounts picked the same name.
WITH named AS (
  SELECT
    id,
    created_at,
    left(
      'preview-' || coalesce(
        nullif(trim(both '-' from lower(regexp_replace(coalesce(name, ''), '[^a-zA-Z0-9]+', '-', 'g'))), ''),
        'site'
      ),
      48
    ) AS raw
  FROM afucloud.hosting_projects
), cleaned AS (
  SELECT id, created_at, trim(both '-' from raw) AS base FROM named
), ranked AS (
  SELECT id, base, row_number() OVER (PARTITION BY base ORDER BY created_at, id) AS n FROM cleaned
)
UPDATE afucloud.hosting_projects AS project
SET platform_hostname = (CASE WHEN ranked.n = 1 THEN ranked.base ELSE ranked.base || '-' || ranked.n END) || '.afuchat.com'
FROM ranked
WHERE project.id = ranked.id
  AND project.platform_hostname IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS hosting_projects_platform_hostname_unique
  ON afucloud.hosting_projects (lower(platform_hostname));
