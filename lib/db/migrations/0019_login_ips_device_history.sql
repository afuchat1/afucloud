-- Sign-in history is kept per address and device so account settings can list
-- each device separately and end one device's session. 0018 re-added a
-- (user_id, ip) constraint to unblock writes; it would collapse two devices on
-- the same address into one row, so drop it and keep the per-device index.
ALTER TABLE afucloud.login_ips
  DROP CONSTRAINT IF EXISTS login_ips_user_id_ip_unique;
DROP INDEX IF EXISTS afucloud.login_ips_user_id_ip_unique;

CREATE UNIQUE INDEX IF NOT EXISTS login_ips_user_device_unique
  ON afucloud.login_ips (user_id, ip, user_agent) NULLS NOT DISTINCT;
