/**
 * Creates the `afucloud`, `accounts` and `auth` schemas on the LOCAL database
 * before `drizzle-kit push` runs.
 *
 * push reads the database with `search_path=afucloud,accounts,public`, and on a
 * database where those schemas do not exist yet that read fails with
 * `error: schema "accounts" does not exist`, so a fresh local database could
 * never be bootstrapped. The shared Supabase project already has them, so this
 * script does nothing when a Supabase target is configured.
 */
import pg from "pg";

const SCHEMAS = ["afucloud", "accounts", "auth"];

const supabaseTarget =
  Boolean(process.env.SUPABASE_PROJECT_ID) || Boolean(process.env.SUPABASE_DB_HOST);

if (supabaseTarget) {
  console.log("Supabase target configured; leaving its schemas untouched.");
  process.exit(0);
}

const url = process.env.POSTGRES_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.log("No local database URL configured; nothing to create.");
  process.exit(0);
}

const client = new pg.Client({
  connectionString: url,
  ssl: { rejectUnauthorized: false },
});

await client.connect();
try {
  for (const schema of SCHEMAS) {
    await client.query(`create schema if not exists "${schema}"`);
  }
  console.log(`Ensured schemas: ${SCHEMAS.join(", ")}`);
} finally {
  await client.end();
}
