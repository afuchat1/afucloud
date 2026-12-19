import { index, pgSchema, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { authUsersTable } from "./auth-users";

const afucloudSchema = pgSchema("afucloud");

/**
 * IP addresses AfuCloud has seen sign in to each account.
 *
 * This table is deliberately owned by AfuCloud (afucloud schema). A sign-in on
 * another Afu product must never make AfuCloud treat an address as already
 * known, and AfuCloud must never send an alert for another product's sign-in.
 */
export const loginIpsTable = afucloudSchema.table("login_ips", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  ip: text("ip").notNull(),
  userAgent: text("user_agent"),
  locationCity: text("location_city"),
  locationCountry: text("location_country"),
  locationCountryCode: text("location_country_code"),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  userDeviceUnique: uniqueIndex("login_ips_user_device_unique").on(table.userId, table.ip, table.userAgent),
  userIndex: index("login_ips_user_id_idx").on(table.userId),
}));

export type LoginIp = typeof loginIpsTable.$inferSelect;
