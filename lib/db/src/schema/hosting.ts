import { createInsertSchema } from "drizzle-zod";
import {
  boolean,
  index,
  integer,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod/v4";
import { authUsersTable } from "./auth-users";
import { organizationsTable } from "./organizations";

const afucloudSchema = pgSchema("afucloud");

export const githubInstallationsTable = afucloudSchema.table("github_installations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  organizationId: uuid("organization_id").notNull()
    .references(() => organizationsTable.id, { onDelete: "cascade" }),
  installationId: text("installation_id").notNull(),
  accountLogin: text("account_login").notNull(),
  accountType: text("account_type").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => ({
  // One installation may be linked by several organizations, so the
  // uniqueness is per organization. Webhook deliveries look rows up by
  // installation_id alone, which keeps its own plain index.
  organizationInstallationUnique: uniqueIndex("github_installations_org_installation_unique")
    .on(table.organizationId, table.installationId),
  installationIndex: index("github_installations_installation_id_idx").on(table.installationId),
  ownerIndex: index("github_installations_user_id_idx").on(table.userId),
  organizationIndex: index("github_installations_organization_idx").on(table.organizationId),
}));

export const hostingOAuthStatesTable = afucloudSchema.table("hosting_oauth_states", {
  stateHash: text("state_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  organizationId: uuid("organization_id").references(() => organizationsTable.id, { onDelete: "cascade" }),
  githubUserId: text("github_user_id"),
  githubLogin: text("github_login"),
  githubAccessTokenEncrypted: text("github_access_token_encrypted"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hostingProjectsTable = afucloudSchema.table("hosting_projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  organizationId: uuid("organization_id").notNull()
    .references(() => organizationsTable.id, { onDelete: "cascade" }),
  githubInstallationId: uuid("github_installation_id").notNull()
    .references(() => githubInstallationsTable.id, { onDelete: "cascade" }),
  githubRepositoryId: text("github_repository_id").notNull(),
  repositoryFullName: text("repository_full_name").notNull(),
  repositoryPrivate: boolean("repository_private").notNull().default(false),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  productionBranch: text("production_branch").notNull(),
  rootDirectory: text("root_directory").notNull().default("."),
  framework: text("framework").notNull().default("auto"),
  runtime: text("runtime").notNull().default("static"),
  provider: text("provider").notNull().default("cloudflare_pages"),
  providerAccountId: text("provider_account_id"),
  installCommand: text("install_command"),
  buildCommand: text("build_command"),
  outputDirectory: text("output_directory"),
  runCommand: text("run_command"),
  previewDeploymentsEnabled: boolean("preview_deployments_enabled").notNull().default(true),
  providerProjectName: text("provider_project_name"),
  /** Readable address the site is published on, e.g. `preview-honeybee.afuchat.com`. */
  platformHostname: text("platform_hostname"),
  /** Set when the plan no longer allows the site to keep deploying. */
  pausedAt: timestamp("paused_at", { withTimezone: true }),
  pauseReason: text("pause_reason"),
  /** Set when the paused site's addresses were replaced by the paused page. */
  servingPausedAt: timestamp("serving_paused_at", { withTimezone: true }),
  /** The Worker version that was live before the pause, deployed again on resume. */
  pausedWorkerVersionId: text("paused_worker_version_id"),
  /** The Pages deployment that carries the paused page, skipped by a resume. */
  pausedPagesDeploymentId: text("paused_pages_deployment_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => ({
  organizationSlugUnique: uniqueIndex("hosting_projects_organization_slug_unique").on(table.organizationId, table.slug),
  repositoryIndex: index("hosting_projects_repository_idx").on(table.githubRepositoryId),
  ownerIndex: index("hosting_projects_user_id_idx").on(table.userId),
  organizationIndex: index("hosting_projects_organization_idx").on(table.organizationId),
}));

export const hostingDeploymentsTable = afucloudSchema.table("hosting_deployments", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  organizationId: uuid("organization_id").notNull()
    .references(() => organizationsTable.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => hostingProjectsTable.id, { onDelete: "cascade" }),
  sourceDeploymentId: uuid("source_deployment_id"),
  environment: text("environment").notNull(),
  trigger: text("trigger").notNull(),
  branch: text("branch").notNull(),
  commitSha: text("commit_sha").notNull(),
  commitMessage: text("commit_message"),
  pullRequestNumber: integer("pull_request_number"),
  sourceDeliveryId: text("source_delivery_id"),
  status: text("status").notNull().default("queued"),
  provider: text("provider").notNull(),
  providerDeploymentId: text("provider_deployment_id"),
  deploymentUrl: text("deployment_url"),
  previewUrl: text("preview_url"),
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  leaseTokenHash: text("lease_token_hash"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => ({
  projectCreatedIndex: index("hosting_deployments_project_created_idx").on(table.projectId, table.createdAt),
  queueIndex: index("hosting_deployments_queue_idx").on(table.status, table.availableAt, table.createdAt),
  leaseIndex: index("hosting_deployments_lease_idx").on(table.lockedAt),
  organizationIndex: index("hosting_deployments_organization_idx").on(table.organizationId),
}));

export const hostingDeploymentLogsTable = afucloudSchema.table("hosting_deployment_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  deploymentId: uuid("deployment_id").notNull().references(() => hostingDeploymentsTable.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  level: text("level").notNull().default("info"),
  stage: text("stage").notNull(),
  message: text("message").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  sequenceUnique: uniqueIndex("hosting_deployment_logs_sequence_unique").on(table.deploymentId, table.sequence),
  deploymentIndex: index("hosting_deployment_logs_deployment_idx").on(table.deploymentId, table.createdAt),
}));

export const hostingEnvironmentVariablesTable = afucloudSchema.table("hosting_environment_variables", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  organizationId: uuid("organization_id").notNull()
    .references(() => organizationsTable.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => hostingProjectsTable.id, { onDelete: "cascade" }),
  environment: text("environment").notNull(),
  name: text("name").notNull(),
  encryptedValue: text("encrypted_value").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => ({
  nameUnique: uniqueIndex("hosting_environment_variables_name_unique").on(table.projectId, table.environment, table.name),
  projectIndex: index("hosting_environment_variables_project_idx").on(table.projectId),
  organizationIndex: index("hosting_environment_variables_organization_idx").on(table.organizationId),
}));

export const hostingDomainsTable = afucloudSchema.table("hosting_domains", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  organizationId: uuid("organization_id").notNull()
    .references(() => organizationsTable.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => hostingProjectsTable.id, { onDelete: "cascade" }),
  hostname: text("hostname").notNull(),
  verificationToken: text("verification_token"),
  verificationStatus: text("verification_status").notNull().default("pending"),
  sslStatus: text("ssl_status").notNull().default("pending"),
  providerDomainId: text("provider_domain_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => ({
  hostnameUnique: uniqueIndex("hosting_domains_hostname_unique").on(table.hostname),
  projectIndex: index("hosting_domains_project_idx").on(table.projectId),
  organizationIndex: index("hosting_domains_organization_idx").on(table.organizationId),
}));

export const hostingWebhookDeliveriesTable = afucloudSchema.table("hosting_webhook_deliveries", {
  deliveryId: text("delivery_id").primaryKey(),
  event: text("event").notNull(),
  installationId: text("installation_id"),
  status: text("status").notNull().default("received"),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
});

/**
 * AfuCloud Hosting is sold separately from the AfuCloud cloud plans, so a
 * hosting plan lives in its own row per account. One row per user, keyed by
 * `user_id`, mirrors the cloud `billing_subscriptions` table.
 */
export const hostingSubscriptionsTable = afucloudSchema.table("hosting_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  planKey: text("plan_key").notNull(),
  status: text("status").notNull().default("pending_payment"),
  whopProductId: text("whop_product_id"),
  whopPlanId: text("whop_plan_id"),
  whopCheckoutConfigurationId: text("whop_checkout_configuration_id"),
  whopMembershipId: text("whop_membership_id"),
  whopPaymentId: text("whop_payment_id"),
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  manageUrl: text("manage_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  userUnique: uniqueIndex("hosting_subscriptions_user_unique").on(table.userId),
}));

export const hostingRateLimitsTable = afucloudSchema.table("hosting_rate_limits", {
  bucketKey: text("bucket_key").primaryKey(),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
  requestCount: integer("request_count").notNull().default(0),
});

export const insertHostingProjectSchema = createInsertSchema(hostingProjectsTable)
  .omit({ id: true, createdAt: true, updatedAt: true });
export const insertHostingDeploymentSchema = createInsertSchema(hostingDeploymentsTable)
  .omit({ id: true, createdAt: true, updatedAt: true });

export type InsertHostingProject = z.infer<typeof insertHostingProjectSchema>;
export type HostingProject = typeof hostingProjectsTable.$inferSelect;
export type HostingDeployment = typeof hostingDeploymentsTable.$inferSelect;
export type HostingDeploymentLog = typeof hostingDeploymentLogsTable.$inferSelect;
export type HostingDomain = typeof hostingDomainsTable.$inferSelect;
export type GithubInstallation = typeof githubInstallationsTable.$inferSelect;
