/**
 * `push --force` for whichever database is configured.
 *
 * Supabase target: the schema is pushed and any failure is returned, because
 * that is the database the API runs on.
 *
 * Local target: the sandbox's Postgres is only a fallback the API never reads,
 * so it must never block a boot. The schemas are created first (without them
 * drizzle-kit's introspection fails with `error: schema "accounts" does not
 * exist`), and if drizzle-kit still cannot reconcile the database — it plans a
 * DROP SCHEMA for the schemas listed in `schemaFilter` once those schemas hold
 * tables — that is reported in one line instead of a failure.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const supabaseTarget =
  Boolean(process.env.SUPABASE_PROJECT_ID) || Boolean(process.env.SUPABASE_DB_HOST);

function run(command, args) {
  return spawnSync(command, args, {
    cwd: packageRoot,
    encoding: "utf8",
    stdio: supabaseTarget ? "inherit" : "pipe",
  });
}

if (!supabaseTarget) {
  const ensured = spawnSync(process.execPath, ["./scripts/ensure-local-schemas.mjs"], {
    cwd: packageRoot,
    encoding: "utf8",
  });
  if (ensured.status !== 0) {
    console.error(ensured.stderr || ensured.stdout);
    process.exit(ensured.status ?? 1);
  }
}

const push = run("drizzle-kit", ["push", "--force", "--config", "./drizzle.config.ts"]);

if (push.status === 0) {
  if (!supabaseTarget && push.stdout) process.stdout.write(push.stdout);
  process.exit(0);
}

if (supabaseTarget) {
  process.exit(push.status ?? 1);
}

console.log(
  "Local fallback database left as-is: drizzle-kit cannot reconcile a database that already holds AfuCloud's tables. The API runs against Supabase.",
);
process.exit(0);
