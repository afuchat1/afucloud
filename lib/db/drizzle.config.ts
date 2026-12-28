import { defineConfig } from "drizzle-kit";
import path from "path";

const supabasePassword = process.env.SUPABASE_DB_PASSWORD;
const supabaseHost = process.env.SUPABASE_DB_HOST;
const supabaseUser = process.env.SUPABASE_DB_USER;
const supabasePort = process.env.SUPABASE_DB_PORT ?? "5432";
const supabaseDatabase = process.env.SUPABASE_DB_NAME ?? "postgres";
const hasSupabaseTarget = Boolean(supabaseHost || process.env.SUPABASE_PROJECT_ID);

if (hasSupabaseTarget && (!supabasePassword || !supabaseHost || !supabaseUser)) {
  throw new Error(
    "Supabase is configured but SUPABASE_DB_PASSWORD is missing. Refusing to fall back to the local DATABASE_URL.",
  );
}

const dbUrl =
  supabasePassword && supabaseHost && supabaseUser
    ? `postgresql://${encodeURIComponent(supabaseUser)}:${encodeURIComponent(supabasePassword)}@${supabaseHost}:${supabasePort}/${supabaseDatabase}`
    : process.env.POSTGRES_URL ?? process.env.DATABASE_URL;
if (!dbUrl) {
  throw new Error("A database connection must be configured");
}

export default defineConfig({
  schema: path.join(__dirname, "./src/schema/index.ts"),
  dialect: "postgresql",
  schemaFilter: ["afucloud", "accounts", "auth"],
  // Must list every table in ./src/schema: the filter hides the tables it omits
  // from the database side of the diff, so an omitted table that already exists
  // is planned as a CREATE and `push` fails with "relation ... already exists".
  tablesFilter: [
    "activity_logs",
    "api_keys",
    "api_requests",
    "billing_subscriptions",
    "cloudflare_connections",
    "domain_registration_orders",
    "domains",
    "email_outbox",
    "github_installations",
    "hosting_deployment_logs",
    "hosting_deployments",
    "hosting_domains",
    "hosting_environment_variables",
    "hosting_oauth_states",
    "hosting_projects",
    "hosting_rate_limits",
    "hosting_subscriptions",
    "hosting_webhook_deliveries",
    "hostnames",
    "images",
    "login_ips",
    "organization_members",
    "organizations",
    "password_reset_tokens",
    "personal_tokens",
    "profiles",
    "projects",
    "refresh_tokens",
    "storage_containers",
    "storage_objects",
    "users",
    "webhooks",
  ],
  dbCredentials: {
    url: dbUrl,
    ssl: true,
    options: "-c search_path=afucloud,accounts,public",
  },
});
