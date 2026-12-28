import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Settings2 } from 'lucide-react';
import { Link } from '@/lib/navigation';
import {
  getActiveOrganizationId,
  onActiveOrganizationChange,
  setActiveOrganizationId,
} from '@/lib/active-organization';
import { organizationsFetch, type Organization } from '@/lib/organizations-client';

/**
 * The organization every page acts in, available from the sidebar so switching
 * one does not mean opening a product page first.
 */
export function OrganizationSwitcher({ onNavigate }: { onNavigate?: () => void }) {
  const queryClient = useQueryClient();
  const [activeId, setActiveId] = useState<string | null>(() => getActiveOrganizationId());

  const { data } = useQuery({
    queryKey: ['organizations'],
    queryFn: () => organizationsFetch<Organization[]>('/v1/organizations'),
    staleTime: 30_000,
  });
  const organizations = data ?? [];

  useEffect(() => onActiveOrganizationChange(setActiveId), []);

  useEffect(() => {
    if (organizations.length === 0) return;
    if (activeId && organizations.some((organization) => organization.id === activeId)) return;
    const next = organizations[0].id;
    setActiveOrganizationId(next);
    setActiveId(next);
  }, [activeId, organizations]);

  if (organizations.length === 0) return null;

  const active = organizations.find((organization) => organization.id === activeId) ?? organizations[0];

  const selectOrganization = (organizationId: string) => {
    setActiveOrganizationId(organizationId);
    setActiveId(organizationId);
    // Every product page reads the organization through its headers, so their
    // cached data belongs to the previous organization.
    void queryClient.invalidateQueries();
    onNavigate?.();
  };

  return (
    <div className="flex items-center gap-1.5 rounded-md border border-sidebar-border/80 bg-sidebar-accent/40 px-1.5 py-1">
      <Building2 className="h-4 w-4 shrink-0 text-sidebar-foreground/70" aria-hidden="true" />
      <label htmlFor="sidebar-organization" className="sr-only">
        Organization
      </label>
      <select
        id="sidebar-organization"
        value={active.id}
        onChange={(event) => selectOrganization(event.target.value)}
        data-testid="select-sidebar-organization"
        className="h-7 min-w-0 flex-1 cursor-pointer truncate rounded bg-transparent text-[12px] font-semibold text-sidebar-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
      >
        {organizations.map((organization) => (
          <option key={organization.id} value={organization.id}>
            {organization.name}
          </option>
        ))}
      </select>
      <Link
        href="/organization"
        onClick={onNavigate}
        title="Manage organization"
        aria-label="Manage organization"
        data-testid="link-manage-organization"
        className="shrink-0 rounded p-1 text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
      >
        <Settings2 className="h-3.5 w-3.5" />
      </Link>
    </div>
  );
}
