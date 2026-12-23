import { integer, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { authUsersTable } from "./auth-users";
import { projectsTable } from "./projects";
import { apiKeysTable } from "./api_keys";

const afucloudSchema = pgSchema("afucloud");

/** One authenticated developer-API request, so keys can show real usage. */
export const apiRequestsTable = afucloudSchema.table("api_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").references(() => projectsTable.id, { onDelete: "cascade" }),
  apiKeyId: uuid("api_key_id").references(() => apiKeysTable.id, { onDelete: "cascade" }),
  method: text("method").notNull(),
  path: text("path").notNull(),
  status: integer("status"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertApiRequestSchema = createInsertSchema(apiRequestsTable).omit({ id: true, createdAt: true });
export type InsertApiRequest = z.infer<typeof insertApiRequestSchema>;
export type ApiRequest = typeof apiRequestsTable.$inferSelect;
