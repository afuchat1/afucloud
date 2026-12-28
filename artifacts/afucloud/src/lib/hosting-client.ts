import { API_BASE } from '@/lib/api-base';
import { customFetchResponse } from '@workspace/api-client-react';
import { organizationHeaders } from '@/lib/active-organization';

export async function hostingFetch<T>(path: string, init?: RequestInit): Promise<T> {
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

export const statusStyles: Record<string, string> = {
  ready: 'border-transparent bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  success: 'border-transparent bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  deploying: 'border-transparent bg-amber-500/15 text-amber-600 dark:text-amber-400',
  building: 'border-transparent bg-amber-500/15 text-amber-600 dark:text-amber-400',
  running: 'border-transparent bg-amber-500/15 text-amber-600 dark:text-amber-400',
  queued: 'border-transparent bg-muted text-muted-foreground',
  canceled: 'border-transparent bg-muted text-muted-foreground',
  failed: 'border-transparent bg-destructive/15 text-destructive',
  failure: 'border-transparent bg-destructive/15 text-destructive',
};

const statusLabels: Record<string, string> = {
  ready: 'Ready',
  success: 'Ready',
  deploying: 'Building',
  building: 'Building',
  running: 'Building',
  queued: 'Queued',
  canceled: 'Canceled',
  failed: 'Failed',
  failure: 'Failed',
};

export function deploymentStatusLabel(status: string): string {
  return statusLabels[status] ?? status;
}

export const activeDeploymentStatuses = ['queued', 'deploying', 'building', 'running'];

export function isDeploymentActive(status: string | null | undefined): boolean {
  return Boolean(status && activeDeploymentStatuses.includes(status));
}

/** Every site is published under the AfuCloud domain, never the provider's. */
export const AFUCLOUD_SITE_DOMAIN = 'afuchat.com';

/** Mirrors `platformSiteUrl` in @workspace/hosting-core for the browser bundle. */
export function platformSiteUrl(providerProjectName: string): string {
  const name = providerProjectName.trim().toLowerCase();
  const label = name.replace(/^afu-/, '') || name;
  return `https://preview-${label}.${AFUCLOUD_SITE_DOMAIN}`;
}

/**
 * Public hostname of a site, e.g. `preview-afunews.afuchat.com`. The address
 * stored on the site wins, so it stays readable even though the provider
 * project name carries the organization and a random suffix.
 */
export function siteHostFor(providerProjectName: string, platformHostname?: string | null): string {
  if (platformHostname) return platformHostname.toLowerCase();
  return platformSiteUrl(providerProjectName).replace(/^https?:\/\//, '');
}

export function siteUrlFor(
  providerProjectName: string | null | undefined,
  hasReadyDeployment: boolean,
  platformHostname?: string | null,
): string | null {
  if (!providerProjectName || !hasReadyDeployment) return null;
  if (platformHostname) return `https://${platformHostname.toLowerCase()}`;
  return platformSiteUrl(providerProjectName);
}
