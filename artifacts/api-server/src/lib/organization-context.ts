/**
 * The tenant an account-scoped request acts on.
 *
 * Every account works inside an organization, so an account-scoped request
 * always resolves one: the tenant the dashboard asked for when the account is
 * a member of it, otherwise the account's own tenant (provisioned on first
 * use). The dashboard keeps its selected tenant in the browser, so a saved id
 * can outlive the account that chose it — a shared device signed into a second
 * account, or a tenant the user was removed from. That saved id is a
 * preference, never an authorization: it can only ever narrow the request to a
 * tenant the account already belongs to.
 *
 * This mirrors the Cloudflare Worker's `lib/organization-context.ts` so a
 * request resolves the same tenant whichever edge serves it.
 */
import { and, asc, eq } from "drizzle-orm";
import { db, organizationMembersTable, organizationsTable, profilesTable } from "@workspace/db";

const ORGANIZATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OrganizationRole = "owner" | "admin" | "member";

export type OrganizationMembership = {
  organizationId: string;
  role: OrganizationRole;
  /**
   * The permissions the membership holds explicitly. An owner holds every
   * permission implicitly, so an owner's stored list is usually empty.
   */
  permissions: string[];
};

export type OrganizationResolution =
  | { membership: OrganizationMembership }
  | { error: { message: string; status: 400 | 403 } };

/** A membership row as the database stores it. */
type StoredMembership = { organizationId: string; role?: string | null; permissions?: unknown };

/** Keeps only the permission keys the row really holds, without duplicates. */
function permissionsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item === "string" && item.length > 0) seen.add(item);
  }
  return [...seen];
}

/** Normalizes a stored membership row into the shape a request acts on. */
function membershipOf(row: StoredMembership): OrganizationMembership {
  const role: OrganizationRole = row.role === "owner" || row.role === "admin" ? row.role : "member";
  return {
    organizationId: row.organizationId,
    role,
    permissions: permissionsOf(row.permissions),
  };
}

const membershipColumns = {
  organizationId: organizationMembersTable.organizationId,
  role: organizationMembersTable.role,
  permissions: organizationMembersTable.permissions,
};

/** The membership this account holds in one organization, if any. */
async function membershipIn(userId: string, organizationId: string): Promise<OrganizationMembership | null> {
  const [row] = await db
    .select(membershipColumns)
    .from(organizationMembersTable)
    .where(and(
      eq(organizationMembersTable.organizationId, organizationId),
      eq(organizationMembersTable.userId, userId),
    ))
    .limit(1);
  return row ? membershipOf(row) : null;
}

/**
 * The account's own tenant: the oldest organization it belongs to. It is the
 * tenant a request falls back to when the caller names none.
 */
async function oldestMembership(userId: string): Promise<OrganizationMembership | null> {
  const [row] = await db
    .select(membershipColumns)
    .from(organizationMembersTable)
    .where(eq(organizationMembersTable.userId, userId))
    .orderBy(asc(organizationMembersTable.createdAt))
    .limit(1);
  return row ? membershipOf(row) : null;
}

/** The name a brand-new tenant takes from the account that owns it. */
async function profileNameFor(userId: string): Promise<string> {
  const [profile] = await db
    .select({ fullName: profilesTable.fullName, name: profilesTable.name, email: profilesTable.email })
    .from(profilesTable)
    .where(eq(profilesTable.userId, userId))
    .limit(1)
    .catch(() => []);
  return String(profile?.fullName || profile?.name || profile?.email || "Workspace").slice(0, 80);
}

/**
 * Gives an account that has no tenant one of its own. The caller becomes its
 * owner, so an account never exists without somewhere to put its work.
 */
async function provisionOrganization(userId: string): Promise<OrganizationMembership | null> {
  const name = await profileNameFor(userId);
  const slug = `tenant-${userId.replace(/-/g, "")}`.slice(0, 60);
  try {
    const [organization] = await db
      .insert(organizationsTable)
      .values({ name, slug, createdBy: userId })
      .returning({ id: organizationsTable.id });
    if (organization) {
      // A concurrent request may have created the same membership first; the
      // row it wrote is the one that counts either way.
      await db
        .insert(organizationMembersTable)
        .values({ organizationId: organization.id, userId, role: "owner", permissions: [] })
        .onConflictDoNothing();
      return { organizationId: organization.id, role: "owner", permissions: [] };
    }
  } catch {
    // A concurrent request may have created the tenant first; re-read below.
  }
  return oldestMembership(userId).catch(() => null);
}

/**
 * Gives an account its organization right away, so no account exists without
 * one. Registration calls this; every later request also resolves a tenant
 * lazily, so an account created before this ran still gets one on first use.
 */
export async function ensureAccountOrganization(userId: string): Promise<OrganizationMembership | null> {
  const existing = await oldestMembership(userId).catch(() => null);
  if (existing) return existing;
  return provisionOrganization(userId).catch(() => null);
}

export async function resolveAccountOrganization(
  userId: string,
  requested?: string | null,
): Promise<OrganizationResolution> {
  const requestedId = requested?.trim();
  let membership: OrganizationMembership | null = null;
  if (requestedId) {
    if (!ORGANIZATION_ID_PATTERN.test(requestedId)) {
      return { error: { message: "Invalid organization identifier", status: 400 } };
    }
    membership = await membershipIn(userId, requestedId).catch(() => null);
    if (!membership) {
      console.warn("[AfuCloud Auth] saved organization is not a membership; using the account tenant");
    }
  }
  if (!membership) membership = await oldestMembership(userId).catch(() => null);
  if (!membership) membership = await provisionOrganization(userId).catch(() => null);
  if (!membership) {
    return { error: { message: "No organization is available for this account", status: 403 } };
  }
  return { membership };
}
