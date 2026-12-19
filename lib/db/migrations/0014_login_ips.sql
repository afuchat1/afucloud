-- AfuCloud-owned sign-in IP history, used to detect a first sign-in from a new
-- address and alert the account owner. Kept inside the afucloud schema so no
-- other Afu product's sign-in can mark an address as known for AfuCloud.
create table if not exists afucloud.login_ips (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  ip text not null,
  user_agent text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint login_ips_user_id_ip_unique unique (user_id, ip)
);

create index if not exists login_ips_user_id_idx on afucloud.login_ips (user_id);

alter table afucloud.login_ips enable row level security;

grant select, insert, update, delete on afucloud.login_ips to service_role;
