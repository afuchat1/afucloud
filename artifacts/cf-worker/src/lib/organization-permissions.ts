/**
 * What a member of an organization may change on the platform.
 *
 * Every product area of AfuCloud is covered here — organization settings, the
 * team itself, billing, hosting, the cloud products and developer keys — so an
 * organization owner grants access to the whole platform, not just hosting.
 * Reading stays available to every member; a permission decides what a member
 * may change. Owners always hold every permission and cannot be limited.
 */

export type OrganizationRole = "owner" | "admin" | "member";

export const ORGANIZATION_PERMISSION_GROUPS = [
  {
    key: "organization",
    name: "Organization",
    description: "How the organization itself is run.",
    permissions: [
      {
        key: "organization.settings",
        name: "Organization settings",
        description: "Rename the organization and change how it is configured.",
      },
      {
        key: "organization.members",
        name: "Team and access",
        description: "Add or remove members and choose the permissions each one holds.",
      },
      {
        key: "organization.billing",
        name: "Billing",
        description: "See and change the plans, payment method and invoices for this organization.",
      },
    ],
  },
  {
    key: "hosting",
    name: "Hosting",
    description: "Sites built from a repository and served by AfuCloud.",
    permissions: [
      {
        key: "hosting.projects",
        name: "Hosted sites",
        description: "Create, rename, pause and delete hosted sites.",
      },
      {
        key: "hosting.deploy",
        name: "Deployments",
        description: "Deploy a site, redeploy a build and roll back to an earlier one.",
      },
      {
        key: "hosting.domains",
        name: "Custom domains",
        description: "Connect, verify and remove the domains a site answers on.",
      },
      {
        key: "hosting.environment",
        name: "Environment variables",
        description: "Read and change the secrets a site is built with.",
      },
      {
        key: "hosting.github",
        name: "GitHub connection",
        description: "Connect and disconnect the GitHub installation that deploys sites.",
      },
    ],
  },
  {
    key: "cloud",
    name: "Cloud products",
    description: "Image delivery and object storage.",
    permissions: [
      {
        key: "cloud.projects",
        name: "Image projects",
        description: "Create and manage image delivery projects and their keys.",
      },
      {
        key: "cloud.storage",
        name: "Object storage",
        description: "Create and manage storage containers and their files.",
      },
    ],
  },
  {
    key: "developer",
    name: "Developer",
    description: "Programmatic access to the account.",
    permissions: [
      {
        key: "developer.keys",
        name: "API tokens and webhooks",
        description: "Issue, rotate and revoke API tokens and webhooks.",
      },
    ],
  },
] as const;

export type OrganizationPermission =
  (typeof ORGANIZATION_PERMISSION_GROUPS)[number]["permissions"][number]["key"];

/** Every permission key, in catalog order. */
export const ORGANIZATION_PERMISSIONS: OrganizationPermission[] =
  ORGANIZATION_PERMISSION_GROUPS.flatMap(group =>
    group.permissions.map(permission => permission.key),
  ) as OrganizationPermission[];

/** One-click access levels the member editor offers on top of the checkboxes. */
export const ORGANIZATION_PERMISSION_PRESETS = [
  {
    key: "full",
    name: "Full access",
    description: "Everything, including billing and the team.",
    permissions: ORGANIZATION_PERMISSIONS,
  },
  {
    key: "standard",
    name: "Build and deploy",
    description: "Every product area, without organization settings or billing.",
    permissions: ORGANIZATION_PERMISSIONS.filter(permission => !permission.startsWith("organization.")),
  },
  {
    key: "billing",
    name: "Billing only",
    description: "See and manage this organization's plans and invoices.",
    permissions: ["organization.billing"] as OrganizationPermission[],
  },
  {
    key: "read-only",
    name: "Read only",
    description: "See everything in the organization without changing it.",
    permissions: [] as OrganizationPermission[],
  },
] as const;

export type OrganizationPermissionPresetKey =
  (typeof ORGANIZATION_PERMISSION_PRESETS)[number]["key"];

const knownPermissions = new Set<string>(ORGANIZATION_PERMISSIONS);

/** Drops anything that is not a current permission key, and duplicates. */
export function normalizeOrganizationPermissions(value: unknown): OrganizationPermission[] {
  const list = Array.isArray(value) ? value : [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item === "string" && knownPermissions.has(item)) seen.add(item);
  }
  return ORGANIZATION_PERMISSIONS.filter(permission => seen.has(permission));
}

/** The permissions an organization grants by default for a role. */
export function defaultPermissionsForRole(role: OrganizationRole): OrganizationPermission[] {
  if (role === "owner") return [...ORGANIZATION_PERMISSIONS];
  if (role === "admin") {
    return ORGANIZATION_PERMISSIONS.filter(permission => permission !== "organization.billing");
  }
  return [];
}

/** The permissions a membership really holds: owners hold all of them. */
export function effectiveOrganizationPermissions(
  role: OrganizationRole | string | undefined,
  permissions: unknown,
): OrganizationPermission[] {
  if (role === "owner") return [...ORGANIZATION_PERMISSIONS];
  return normalizeOrganizationPermissions(permissions);
}

export function hasOrganizationPermission(
  role: OrganizationRole | string | undefined,
  permissions: unknown,
  permission: OrganizationPermission,
): boolean {
  return effectiveOrganizationPermissions(role, permissions).includes(permission);
}

export function presetForKey(
  key: string,
): { key: OrganizationPermissionPresetKey; permissions: OrganizationPermission[] } | null {
  const preset = ORGANIZATION_PERMISSION_PRESETS.find(candidate => candidate.key === key);
  return preset ? { key: preset.key, permissions: [...preset.permissions] } : null;
}
