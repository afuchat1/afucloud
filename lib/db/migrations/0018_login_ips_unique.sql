-- The sign-in history is written with an on_conflict upsert on (user_id, ip).
-- Databases that created afucloud.login_ips before 0014 carried the constraint
-- kept the table but never gained the constraint, so every write failed with a
-- 400 and the history stayed empty. Add it where it is missing.
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'afucloud.login_ips'::regclass
      and conname = 'login_ips_user_id_ip_unique'
  ) then
    alter table afucloud.login_ips
      add constraint login_ips_user_id_ip_unique unique (user_id, ip);
  end if;
end $$;
