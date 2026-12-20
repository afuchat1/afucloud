import { index, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { authUsersTable } from "./auth-users";

const afucloudSchema = pgSchema("afucloud");

/**
 * Single-use password reset links issued by AfuCloud itself.
 *
 * Only the SHA-256 hash of the emailed token is stored, so a database read
 * cannot be replayed as a reset link. Tokens belong to the shared Supabase Auth
 * user but live in AfuCloud's own schema, so an AfuChat password reset never
 * touches them.
 */
export const passwordResetTokensTable = afucloudSchema.table("password_reset_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  requestedIp: text("requested_ip"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => ({
  userIndex: index("password_reset_tokens_user_id_idx").on(table.userId),
}));

export type PasswordResetToken = typeof passwordResetTokensTable.$inferSelect;
