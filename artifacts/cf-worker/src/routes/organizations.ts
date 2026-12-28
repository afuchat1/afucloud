import { Hono } from "hono";
import type { AuthVariables, DbClient, Env } from "../types";
import { createDbClient } from "../lib/db";
import { requireAuth } from "../middleware/auth";
import { randomUrlSafeToken } from "@workspace/hosting-core";
import { getHostingSummary, startOfMonth } from "../lib/hosting-billing";
import {
  ORGANIZATION_PERMISSION_GROUPS,
  ORGANIZATION_PERMISSION_PRESETS,
  defaultPermissionsForRole,
  effectiveOrganizationPermissions,
  normalizeOrganizationPermissions,
  type OrganizationPermission,
  type OrganizationRole,
} from "../lib/organization-permissions";

type WorkerContext = { Bindings: Env; Variables: AuthVariables };

const organizations = new Hono<WorkerContext>();
const roles = new Set(["owner", "admin", "member"]);

function safeText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= maxLength ? normalized : null;
}

function organizationSlug(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "tenant";
  const suffix = randomUrlSafeToken(6).toLowerCase().replace(/[_-]/g, "a");
  return `${base}-${suffix}`.slice(0, 60);
}

function roleOf(value: unknown): OrganizationRole | null {
  return typeof value === "string" && roles.has(value) ? value as OrganizationRole : null;
}

function publicOrganization(organization: any, role: OrganizationRole, permissions: unknown) {
  return {
    id: organization.id,
    name: organization.name,
    slug: organization.slug,
    role,
    permissions: effectiveOrganizationPermissions(role, permissions),
    createdAt: organization.created_at,
  };
}

async function membershipFor(db: DbClient, organizationId: string, userId: string) {
  return db.getOrganizationMembership(organizationId, userId);
}

/** Owners hold every permission; everyone else holds what the organization granted. */
function permissionsOf(membership: any): OrganizationPermission[] {
  return effectiveOrganizationPermissions(membership.role, membership.permissions);
}

function can(membership: any, permission: OrganizationPermission): boolean {
  return permissionsOf(membership).includes(permission);
}

async function memberList(db: DbClient, organizationId: string) {
  const members = await db.getOrganizationMembers(organizationId);
  const profiles = await db.getProfilesByUserIds(members.map(member => member.user_id));
  const profilesById = new Map(profiles.map(profile => [profile.user_id, profile]));
  return members.map(member => {
    const profile = profilesById.get(member.user_id);
    return {
      userId: member.user_id,
      email: profile?.email ?? null,
      name: profile?.full_name ?? profile?.name ?? null,
      role: member.role,
      permissions: permissionsOf(member),
      createdAt: member.created_at,
    };
  });
}

async function ownerCount(db: DbClient, organizationId: string) {
  const members = await db.getOrganizationMembers(organizationId);
  return members.filter(member => member.role === "owner").length;
}

/** The permissions a member may hand out: never more than they hold themselves. */
function mayGrant(caller: any, requested: OrganizationPermission[]): boolean {
  if (caller.role === "owner") return true;
  const held = new Set(permissionsOf(caller));
  return requested.every(permission => held.has(permission));
}

// The catalog the dashboard renders: every platform area a member can be given.
organizations.get("/permissions", requireAuth, c => c.json({
  groups: ORGANIZATION_PERMISSION_GROUPS,
  presets: ORGANIZATION_PERMISSION_PRESETS,
}));

organizations.get("/", requireAuth, async c => {
  try {
    const db = createDbClient(c.env);
    const memberships = await db.getOrganizationMemberships(c.get("userId"));
    return c.json(memberships.map(membership => {
      const organization = membership.organizations ?? {};
      return publicOrganization(
        {
          id: membership.organization_id,
          name: organization.name,
          slug: organization.slug,
          created_at: organization.created_at ?? membership.created_at,
        },
        membership.role,
        membership.permissions,
      );
    }));
  } catch {
    return c.json({ error: "Organizations could not be loaded." }, 502);
  }
});

organizations.post("/", requireAuth, async c => {
  const db = createDbClient(c.env);
  const userId = c.get("userId");
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const name = safeText(body?.name, 80);
  if (!name) return c.json({ error: "An organization name is required." }, 400);
  if (!await db.consumeHostingRateLimit(`organizations:create:${userId}`, 5)) {
    return c.json({ error: "Too many organizations were created. Try again in a minute." }, 429);
  }
  try {
    const organization = await db.createOrganization({
      name,
      slug: organizationSlug(name),
      created_by: userId,
    });
    if (!organization) return c.json({ error: "The organization could not be created." }, 502);
    await db.addOrganizationMember({
      organization_id: organization.id,
      user_id: userId,
      role: "owner",
      permissions: defaultPermissionsForRole("owner"),
    });
    return c.json(publicOrganization(organization, "owner", defaultPermissionsForRole("owner")), 201);
  } catch {
    return c.json({ error: "The organization could not be created." }, 502);
  }
});

// Organization settings: the name every member sees in the switcher.
organizations.patch("/:organizationId", requireAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.req.param("organizationId");
  const membership = await membershipFor(db, organizationId, c.get("userId"));
  if (!membership) return c.json({ error: "Organization not found." }, 404);
  if (!can(membership, "organization.settings")) {
    return c.json({ error: "Your organization has not given you permission to change its settings." }, 403);
  }
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const name = safeText(body?.name, 80);
  if (!name) return c.json({ error: "An organization name is required." }, 400);
  try {
    const updated = await db.updateOrganization(organizationId, { name });
    if (!updated) return c.json({ error: "The organization could not be updated." }, 502);
    return c.json(publicOrganization(updated, membership.role, membership.permissions));
  } catch {
    return c.json({ error: "The organization could not be updated." }, 502);
  }
});

organizations.get("/:organizationId/members", requireAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.req.param("organizationId");
  const membership = await membershipFor(db, organizationId, c.get("userId"));
  if (!membership) return c.json({ error: "Organization not found." }, 404);
  try {
    return c.json(await memberList(db, organizationId));
  } catch {
    return c.json({ error: "Organization members could not be loaded." }, 502);
  }
});

organizations.post("/:organizationId/members", requireAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.req.param("organizationId");
  const membership = await membershipFor(db, organizationId, c.get("userId"));
  if (!membership) return c.json({ error: "Organization not found." }, 404);
  if (!can(membership, "organization.members")) {
    return c.json({ error: "Your organization has not given you permission to add members." }, 403);
  }
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const email = safeText(body?.email, 254);
  const role = roleOf(body?.role) ?? "member";
  if (!email || !email.includes("@")) return c.json({ error: "A valid email address is required." }, 400);
  if (role === "owner" && membership.role !== "owner") {
    return c.json({ error: "Only an owner can add another owner." }, 403);
  }
  const permissions = body?.permissions === undefined
    ? defaultPermissionsForRole(role)
    : normalizeOrganizationPermissions(body.permissions);
  if (!mayGrant(membership, permissions)) {
    return c.json({ error: "You cannot grant access you do not hold yourself." }, 403);
  }
  try {
    const profile = await db.getUserByEmail(email);
    if (!profile?.user_id) {
      return c.json({ error: "No AfuCloud account uses that email address yet." }, 404);
    }
    const existing = await membershipFor(db, organizationId, profile.user_id);
    if (existing) return c.json({ error: "That account is already a member of this organization." }, 409);
    await db.addOrganizationMember({
      organization_id: organizationId,
      user_id: profile.user_id,
      role,
      permissions,
    });
    await db.logActivity({
      user_id: c.get("userId"),
      action: "create",
      resource: "organization_member",
      resource_id: profile.user_id,
      metadata: { organizationId, role, permissions },
    });
    return c.json(await memberList(db, organizationId), 201);
  } catch {
    return c.json({ error: "The member could not be added." }, 502);
  }
});

organizations.patch("/:organizationId/members/:userId", requireAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.req.param("organizationId");
  const membership = await membershipFor(db, organizationId, c.get("userId"));
  if (!membership) return c.json({ error: "Organization not found." }, 404);
  if (!can(membership, "organization.members")) {
    return c.json({ error: "Your organization has not given you permission to change members." }, 403);
  }
  const targetUserId = c.req.param("userId");
  const target = await membershipFor(db, organizationId, targetUserId);
  if (!target) return c.json({ error: "That account is not a member of this organization." }, 404);
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const requestedRole = body?.role === undefined ? null : roleOf(body.role);
  if (body?.role !== undefined && !requestedRole) {
    return c.json({ error: "Choose the owner, admin, or member role." }, 400);
  }
  if (target.role === "owner" && membership.role !== "owner") {
    return c.json({ error: "Only an owner can change an owner's access." }, 403);
  }
  if (requestedRole === "owner" && membership.role !== "owner") {
    return c.json({ error: "Only an owner can promote another owner." }, 403);
  }
  if (targetUserId === c.get("userId") && membership.role !== "owner") {
    return c.json({ error: "Only an owner can change their own access." }, 403);
  }

  const role = requestedRole ?? (target.role as OrganizationRole);
  const permissions = body?.permissions === undefined
    ? (requestedRole ? defaultPermissionsForRole(role) : permissionsOf(target))
    : normalizeOrganizationPermissions(body.permissions);
  if (!mayGrant(membership, permissions)) {
    return c.json({ error: "You cannot grant access you do not hold yourself." }, 403);
  }
  if (role === "owner" && target.role === "owner" && permissions.length < permissionsOf(target).length) {
    return c.json({ error: "An owner always holds every permission." }, 409);
  }
  if (target.role === "owner" && role !== "owner" && await ownerCount(db, organizationId) <= 1) {
    return c.json({ error: "An organization needs at least one owner." }, 409);
  }
  try {
    if (requestedRole) await db.updateOrganizationMemberRole(organizationId, targetUserId, role);
    await db.updateOrganizationMemberPermissions(
      organizationId,
      targetUserId,
      effectiveOrganizationPermissions(role, permissions),
    );
    return c.json(await memberList(db, organizationId));
  } catch {
    return c.json({ error: "The member's access could not be changed." }, 502);
  }
});

organizations.delete("/:organizationId/members/:userId", requireAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.req.param("organizationId");
  const membership = await membershipFor(db, organizationId, c.get("userId"));
  if (!membership) return c.json({ error: "Organization not found." }, 404);
  const targetUserId = c.req.param("userId");
  const removingSelf = targetUserId === c.get("userId");
  if (!removingSelf && !can(membership, "organization.members")) {
    return c.json({ error: "Your organization has not given you permission to remove members." }, 403);
  }
  const target = await membershipFor(db, organizationId, targetUserId);
  if (!target) return c.json({ error: "That account is not a member of this organization." }, 404);
  if (target.role === "owner" && await ownerCount(db, organizationId) <= 1) {
    return c.json({ error: "An organization needs at least one owner." }, 409);
  }
  try {
    await db.deleteOrganizationMember(organizationId, targetUserId);
    return c.json(await memberList(db, organizationId));
  } catch {
    return c.json({ error: "The member could not be removed." }, 502);
  }
});

/**
 * What this organization costs: its own projects and the plan that covers them.
 * Adding an organization is free — the bill follows the projects inside it.
 */
organizations.get("/:organizationId/billing", requireAuth, async c => {
  const db = createDbClient(c.env);
  const organizationId = c.req.param("organizationId");
  const membership = await membershipFor(db, organizationId, c.get("userId"));
  if (!membership) return c.json({ error: "Organization not found." }, 404);
  try {
    const members = await db.getOrganizationMembers(organizationId);
    const billingOwner = members.find(member => member.role === "owner") ?? members[0];
    const [summary, sites, domains, buildsThisMonth] = await Promise.all([
      billingOwner
        ? getHostingSummary(db, c.env, billingOwner.user_id).catch(() => null)
        : Promise.resolve(null),
      db.getHostingProjects(organizationId).catch(() => [] as any[]),
      db.countHostingDomainsForOrganization(organizationId).catch(() => 0),
      db.countHostingDeploymentsForOrganizationSince(organizationId, startOfMonth()).catch(() => 0),
    ]);
    return c.json({
      organizationId,
      planKey: summary?.planKey ?? "free",
      plan: summary?.plan ?? null,
      checkoutConfigured: summary?.checkoutConfigured ?? false,
      usage: {
        projects: sites.length,
        pausedProjects: sites.filter((site: any) => site.paused_at).length,
        customDomains: domains,
        buildsThisMonth,
      },
    });
  } catch {
    return c.json({ error: "This organization's billing could not be loaded." }, 502);
  }
});

export default organizations;
