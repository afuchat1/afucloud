-- Each dashboard session records the address and device that created it, so
-- account settings can end one device's session without signing out the others.
ALTER TABLE afucloud.refresh_tokens
  ADD COLUMN IF NOT EXISTS ip text,
  ADD COLUMN IF NOT EXISTS user_agent text;

-- One history row per address and device (previously per address only).
ALTER TABLE afucloud.login_ips DROP CONSTRAINT IF EXISTS login_ips_user_id_ip_unique;
DROP INDEX IF EXISTS afucloud.login_ips_user_id_ip_unique;
CREATE UNIQUE INDEX IF NOT EXISTS login_ips_user_device_unique
  ON afucloud.login_ips (user_id, ip, user_agent) NULLS NOT DISTINCT;
