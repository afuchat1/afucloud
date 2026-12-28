// The tenant an account-scoped request acts on.
//
// Every account works inside an organization, so an account-scoped request
// always resolves one: the tenant the dashboard asked for when the account is
// a member of it, otherwise the account's own tenant (provisioned on first
// use). The dashboard keeps its selected tenant in the browser, so a saved id
// can outlive the account that chose it — a shared device signed into a second
// account, or a tenant the user was removed from. That saved id is a
// preference, never an authorization: it can only ever narrow the request to a
// tenant the account already belongs to.

import {
  defaultPermissionsForRole,
  effectiveOrganizationPermissions,
  type OrganizationPermission,
  type OrganizationRole,
} from "./organization-permissions";

const ORGANIZATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type { OrganizationPermission, OrganizationRole };

export type OrganizationMembership = {
  organization_id: string;
  role: OrganizationRole;
  /** The permissions the membership really holds; owners hold every one. */
  permissions: OrganizationPermission[];
};

/** A membership row as the database stores it. */
type StoredMembership = { organization_id: string; role?: string | null; permissions?: unknown };

/** The database reads tenant resolution needs; a real DbClient satisfies it. */
export type OrganizationStore = {
  getOrganizationMembership(organizationId: string, userId: string): Promise<StoredMembership | null>;
  getDefaultOrganizationMembership(userId: string): Promise<StoredMembership | null>;
  getUserById(id: string): Promise<{ full_name?: string | null; name?: string | null; email?: string | null } | null>;
  createOrganization(data: Record<string, unknown>): Promise<{ id: string } | null>;
  addOrganizationMember(data: Record<string, unknown>): Promise<unknown>;
};

export type OrganizationResolution =
  | { membership: OrganizationMembership }
  | { error: { message: string; status: 400 | 403 } };

/** Normalizes a stored membership row into the shape a request acts on. */
function membershipOf(row: StoredMembership): OrganizationMembership {
  const role = (row.role === "owner" || row.role === "admin" ? row.role : "member") as OrganizationRole;
  return {
    organization_id: row.organization_id,
    role,
    // Owners hold every permission, whatever the row stores.
    permissions: effectiveOrganizationPermissions(role, row.permissions),
  };
}

async function provisionOrganization(store: OrganizationStore, userId: string): Promise<OrganizationMembership | null> {
  const profile = await store.getUserById(userId).catch(() => null);
  const name = String(profile?.full_name || profile?.name || profile?.email || "Workspace").slice(0, 80);
  const slug = `tenant-${userId.replace(/-/g, "")}`.slice(0, 60);
  try {
    const organization = await store.createOrganization({ name, slug, created_by: userId });
    if (organization) {
      await store.addOrganizationMember({
        organization_id: organization.id,
        user_id: userId,
        role: "owner",
        permissions: defaultPermissionsForRole("owner"),
      });
      return {
        organization_id: organization.id,
        role: "owner",
        permissions: defaultPermissionsForRole("owner"),
      };
    }
  } catch {
    // A concurrent request may have created the tenant first; re-read below.
  }
  const existing = await store.getDefaultOrganizationMembership(userId);
  return existing ? membershipOf(existing) : null;
}

/**
 * Gives an account its organization right away, so no account exists without
 * one. Registration calls this; every later request also resolves a tenant
 * lazily, so an account created before this ran still gets one on first use.
 */
export async function ensureAccountOrganization(
  store: OrganizationStore,
  userId: string,
): Promise<OrganizationMembership | null> {
  const existing = await store.getDefaultOrganizationMembership(userId).catch(() => null);
  if (existing) return membershipOf(existing);
  return provisionOrganization(store, userId).catch(() => null);
}

export async function resolveAccountOrganization(
  store: OrganizationStore,
  input: { userId: string; requested?: string | null },
): Promise<OrganizationResolution> {
  const requested = input.requested?.trim();
  let membership: OrganizationMembership | null = null;
  if (requested) {
    if (!ORGANIZATION_ID_PATTERN.test(requested)) {
      return { error: { message: "Invalid organization identifier", status: 400 } };
    }
    const stored = await store.getOrganizationMembership(requested, input.userId);
    if (stored) membership = membershipOf(stored);
    else console.warn("[AfuCloud Auth] saved organization is not a membership; using the account tenant");
  }
  if (!membership) {
    const stored = await store.getDefaultOrganizationMembership(input.userId);
    if (stored) membership = membershipOf(stored);
  }
  if (!membership) membership = await provisionOrganization(store, input.userId);
  if (!membership) {
    return { error: { message: "No organization is available for this account", status: 403 } };
  }
  return { membership };
}
