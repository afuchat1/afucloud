import { API_BASE } from '@/lib/api-base';
import { customFetchResponse } from '@workspace/api-client-react';
import { organizationHeaders } from '@/lib/active-organization';

export type OrganizationRole = 'owner' | 'admin' | 'member';

/** A permission key from the catalog the API publishes. */
export type OrganizationPermission = string;

export type Organization = {
  id: string;
  name: string;
  slug: string;
  role: OrganizationRole;
  /** What this account may change in the organization; owners hold all. */
  permissions: OrganizationPermission[];
  createdAt: string;
};

export type OrganizationMember = {
  userId: string;
  email: string | null;
  name: string | null;
  role: OrganizationRole;
  permissions: OrganizationPermission[];
  createdAt: string;
};

export type PermissionCatalogEntry = {
  key: OrganizationPermission;
  name: string;
  description: string;
};

export type PermissionCatalogGroup = {
  key: string;
  name: string;
  description: string;
  permissions: PermissionCatalogEntry[];
};

export type PermissionPreset = {
  key: string;
  name: string;
  description: string;
  permissions: OrganizationPermission[];
};

export type PermissionCatalog = {
  groups: PermissionCatalogGroup[];
  presets: PermissionPreset[];
};

export type OrganizationBilling = {
  organizationId: string;
  planKey: string;
  plan: { name: string; projects: number; customDomains: number; buildsPerMonth: number } | null;
  checkoutConfigured: boolean;
  usage: {
    projects: number;
    pausedProjects: number;
    customDomains: number;
    buildsThisMonth: number;
  };
};

export async function organizationsFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await customFetchResponse(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...organizationHeaders(),
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

/**
 * Whether an organization member holds a permission. Owners always do: their
 * access cannot be limited, so the platform never has an organization nobody
 * can administer.
 */
export function holdsPermission(
  role: OrganizationRole | undefined,
  permissions: OrganizationPermission[] | undefined,
  permission: OrganizationPermission,
): boolean {
  if (role === 'owner') return true;
  return Array.isArray(permissions) && permissions.includes(permission);
}

export function canManageOrganization(
  role: OrganizationRole | undefined,
  permissions?: OrganizationPermission[],
): boolean {
  return holdsPermission(role, permissions, 'organization.settings');
}
