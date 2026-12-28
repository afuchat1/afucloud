-- Hosting on AfuCloud's own VPS: sites run in Docker containers behind Caddy
-- instead of being uploaded to a managed provider.
ALTER TABLE afucloud.hosting_projects
  DROP CONSTRAINT IF EXISTS hosting_projects_provider_check;
ALTER TABLE afucloud.hosting_projects
  ADD CONSTRAINT hosting_projects_provider_check
  CHECK (provider IN ('cloudflare_pages', 'cloudflare_workers', 'cloudflare_containers', 'vps'));

ALTER TABLE afucloud.hosting_deployments
  DROP CONSTRAINT IF EXISTS hosting_deployments_provider_check;
ALTER TABLE afucloud.hosting_deployments
  ADD CONSTRAINT hosting_deployments_provider_check
  CHECK (provider IN ('cloudflare_pages', 'cloudflare_workers', 'cloudflare_containers', 'vps'));
