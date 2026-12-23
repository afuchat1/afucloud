-- Every Afu account owns one username in its shared accounts.profiles row, so
-- the same handle follows the person into AfuChat and the other Afu products.
-- A username created automatically carries the prefix of the platform that
-- signed the account up (AfuCloud → cloud_user_011), which is how an account
-- shows where it came from.
--
-- Accounts that never had a username are given one here. A username a person
-- chose is never replaced, and the identifier is only filled while it is NULL,
-- so this is additive and safe to run repeatedly.

ALTER TABLE accounts.profiles ADD COLUMN IF NOT EXISTS username text;

-- Case-insensitive uniqueness. Postgres treats NULLs as distinct, so the index
-- can exist while rows are still being filled in, and a collision during the
-- backfill is rejected by it instead of silently duplicating a handle.
CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_lower_unique
  ON accounts.profiles (lower(username));

DO $$
DECLARE
  profile_id uuid;
  candidate text;
  assigned boolean;
BEGIN
  FOR profile_id IN SELECT id FROM accounts.profiles WHERE username IS NULL LOOP
    assigned := false;
    WHILE NOT assigned LOOP
      candidate := 'cloud_user_' || lpad((1 + floor(random() * 999999))::int::text, 3, '0');
      BEGIN
        UPDATE accounts.profiles SET username = candidate WHERE id = profile_id;
        assigned := true;
      EXCEPTION WHEN unique_violation THEN
        -- Another account already owns this number; draw another.
      END;
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE accounts.profiles DROP CONSTRAINT IF EXISTS profiles_username_format;
ALTER TABLE accounts.profiles
  ADD CONSTRAINT profiles_username_format
  CHECK (username IS NULL OR username ~ '^[a-z][a-z0-9_]{2,29}$');
