import { index, jsonb, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { authUsersTable } from "./auth-users";

const afucloudSchema = pgSchema("afucloud");

/**
 * A tenant. Hosting resources (sites, builds, logs, previews, domains and
 * deployment credentials) belong to an organization, not to one person.
 */
export const organizationsTable = afucloudSchema.table("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  createdBy: uuid("created_by").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => ({
  slugUnique: uniqueIndex("organizations_slug_unique").on(table.slug),
}));

export const organizationMembersTable = afucloudSchema.table("organization_members", {
  organizationId: uuid("organization_id").notNull()
    .references(() => organizationsTable.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("member"),
  // Which parts of the platform this member may change. Owners hold every
  // permission implicitly; members only what their organization granted.
  permissions: jsonb("permissions").$type<string[]>().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  memberUnique: primaryKey({ columns: [table.organizationId, table.userId] }),
  userIndex: index("organization_members_user_idx").on(table.userId),
}));

export const insertOrganizationSchema = createInsertSchema(organizationsTable)
  .omit({ id: true, createdAt: true, updatedAt: true });
export type InsertOrganization = z.infer<typeof insertOrganizationSchema>;
export type Organization = typeof organizationsTable.$inferSelect;
export type OrganizationMember = typeof organizationMembersTable.$inferSelect;
export type OrganizationRole = "owner" | "admin" | "member";
