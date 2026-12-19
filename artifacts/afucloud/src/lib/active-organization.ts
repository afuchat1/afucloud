// The tenant the dashboard is acting in. Persisted per browser so a member of
// several organizations keeps their selection between visits.
const STORAGE_KEY = 'afucloud.activeOrganization';
const CHANGE_EVENT = 'afucloud:organization-changed';

let cached: string | null = null;

export function getActiveOrganizationId(): string | null {
  if (cached) return cached;
  if (typeof window === 'undefined') return null;
  cached = window.localStorage.getItem(STORAGE_KEY);
  return cached;
}

export function setActiveOrganizationId(organizationId: string | null): void {
  cached = organizationId;
  if (typeof window === 'undefined') return;
  if (organizationId) window.localStorage.setItem(STORAGE_KEY, organizationId);
  else window.localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: organizationId }));
}

export function organizationHeaders(): Record<string, string> {
  const organizationId = getActiveOrganizationId();
  return organizationId ? { 'X-Afu-Organization': organizationId } : {};
}

export function onActiveOrganizationChange(listener: (organizationId: string | null) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => listener((event as CustomEvent<string | null>).detail ?? null);
  window.addEventListener(CHANGE_EVENT, handler);
  return () => window.removeEventListener(CHANGE_EVENT, handler);
}
