import { API_BASE } from '@/lib/api-base';
import { customFetchResponse } from '@workspace/api-client-react';
import { organizationHeaders } from '@/lib/active-organization';

export type OrganizationRole = 'owner' | 'admin' | 'member';

export type Organization = {
  id: string;
  name: string;
  slug: string;
  role: OrganizationRole;
  createdAt: string;
};

export type OrganizationMember = {
  userId: string;
  email: string | null;
  name: string | null;
  role: OrganizationRole;
  createdAt: string;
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

export function canManageOrganization(role: OrganizationRole | undefined): boolean {
  return role === 'owner' || role === 'admin';
}
