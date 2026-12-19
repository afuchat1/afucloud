-- Place resolved from each sign-in address, shown in account settings and in the alert email.
ALTER TABLE afucloud.login_ips
  ADD COLUMN IF NOT EXISTS location_city text,
  ADD COLUMN IF NOT EXISTS location_country text,
  ADD COLUMN IF NOT EXISTS location_country_code text;
