import { boolean, pgSchema, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { authUsersTable } from "./auth-users";
import { organizationsTable } from "./organizations";

const afucloudSchema = pgSchema("afucloud");

export const billingSubscriptionsTable = afucloudSchema.table("billing_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  /**
   * The organization this plan pays for. A plan belongs to one organization, so
   * any member it granted billing access keeps it paying for the same
   * resources whoever checked out.
   */
  organizationId: uuid("organization_id").references(() => organizationsTable.id, { onDelete: "cascade" }),
  /** The account that paid for it: Whop attribution and the AfuChat premium it grants. */
  userId: uuid("user_id").notNull().references(() => authUsersTable.id, { onDelete: "cascade" }),
  tierKey: text("tier_key").notNull(),
  status: text("status").notNull().default("pending_payment"),
  whopPlanId: text("whop_plan_id"),
  whopCheckoutConfigurationId: text("whop_checkout_configuration_id"),
  whopMembershipId: text("whop_membership_id"),
  whopPaymentId: text("whop_payment_id"),
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  manageUrl: text("manage_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => ({
  organizationUnique: uniqueIndex("billing_subscriptions_organization_unique").on(table.organizationId),
}));
