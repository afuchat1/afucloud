import type { Context } from "hono";
import type { createDbClient } from "./lib/db";

export interface Env {
  // Vars
  SUPABASE_URL: string;
  SUPABASE_PROJECT_ID: string;
  SUPABASE_DB_SCHEMA?: string;
  R2_BUCKET_NAME: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDFLARE_R2_ACCESS_KEY_ID: string;
  API_BASE_URL?: string;
  PUBLIC_SITE_URL?: string;
  // Base URL of the AfuCloud build runner that builds direct-upload Pages sites.
  BUILD_RUNNER_URL?: string;
  // The build runner installed on AfuCloud's own server. VPS projects build and
  // run there instead of being published to a managed provider.
  VPS_RUNNER_URL?: string;
  VPS_RUNNER_TOKEN?: string;
  // Domain VPS sites are published under, e.g. preview-<site>.135.181.26.88.sslip.io
  VPS_SITE_DOMAIN?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_ENFORCEMENT_ENABLED?: string;
  DASHBOARD_ALLOWED_ORIGINS?: string;
  NODE_ENV: string;
  AFU_CUSTOM_HOSTNAME_TARGET?: string;
  // AfuCloud's own authoritative DNS (PowerDNS on the AfuCloud VPS).
  AFU_DNS_API_URL?: string;
  AFU_DNS_API_KEY?: string;
  AFU_DNS_NAMESERVERS?: string;
  // Platform-owned domain hosting sites are published on, e.g. preview-<site>.afuchat.com
  AFU_HOSTING_CNAME_DOMAIN?: string;
  CLOUDFLARE_OAUTH_CLIENT_ID?: string;
  CLOUDFLARE_OAUTH_REDIRECT_URI?: string;
  DOMAIN_REGISTRATION_MARKUP_PERCENT?: string;
  WHOP_COMPANY_ID?: string;
  WHOP_PRODUCT_ID?: string;
  WHOP_PRO_PLAN_ID?: string;
  WHOP_BUSINESS_PLAN_ID?: string;
  // AfuCloud Hosting is sold as its own Whop product, separate from the cloud plans.
  WHOP_HOSTING_PRODUCT_ID?: string;
  WHOP_HOSTING_STARTER_PLAN_ID?: string;
  WHOP_HOSTING_BUSINESS_PLAN_ID?: string;
  WHOP_HOSTING_AGENCY_PLAN_ID?: string;
  RESEND_API_KEY?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_SLUG?: string;
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_AUTH_CALLBACK_URL?: string;

  // Secrets
  SUPABASE_SERVICE_KEY: string;
  SUPABASE_ANON_KEY: string;
  JWT_SECRET: string;
  TURNSTILE_SECRET_KEY?: string;
  CLOUDFLARE_R2_SECRET_ACCESS_KEY: string;
  // Account-scoped token AfuCloud builds and publishes customer sites with.
  // Sites live in AfuCloud's own provider account, so no customer token is used.
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_OAUTH_CLIENT_SECRET?: string;
  CLOUDFLARE_OAUTH_STATE_SECRET?: string;
  CLOUDFLARE_TOKEN_ENCRYPTION_KEY?: string;
  CLOUDFLARE_REGISTRAR_API_TOKEN?: string;
  WHOP_API_KEY?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  HOSTING_ENCRYPTION_KEY?: string;
  // Shared bearer secret between the API Worker and the AfuCloud build runner.
  BUILD_RUNNER_TOKEN?: string;
  // Engagera API key (eng_...), used by the Copilot, Deploy Doctor and project starter.
  ENGAGERA_API_KEY?: string;

  // Bindings
  IMAGES_BUCKET: R2Bucket;
  // Engagera AI gateway (engagera-api-v2). Same-zone Worker→Worker calls need a
  // service binding; the public api.afuchat.com/v1/ai URL fails with error 1042.
  ENGAGERA_AI?: Fetcher;
}

export interface AuthVariables {
  userId: string;
  email: string;
  // The refresh-token row this dashboard session belongs to, so account
  // settings can end one device without signing out the others.
  sessionId?: string;
  authKind: "dashboard_session" | "personal_token" | "project_key";
  projectId?: string;
  // The tenant this request acts on. Resolved from the X-Afu-Organization
  // header or the caller's first membership.
  organizationId?: string;
  organizationRole?: "owner" | "admin" | "member";
  // What the organization granted this member; owners hold every permission.
  organizationPermissions?: string[];
  scopes: string[];
}

export type AppContext = Context<{ Bindings: Env; Variables: AuthVariables }>;
export type DbClient = ReturnType<typeof createDbClient>;
