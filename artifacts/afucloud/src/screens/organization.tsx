import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { Building2, CreditCard, Plus, ShieldCheck, Trash2, Users } from 'lucide-react';
import { formatNumber } from '@/lib/utils';
import {
  getActiveOrganizationId,
  onActiveOrganizationChange,
  setActiveOrganizationId,
} from '@/lib/active-organization';
import {
  holdsPermission,
  organizationsFetch,
  type Organization,
  type OrganizationBilling,
  type OrganizationMember,
  type OrganizationRole,
  type PermissionCatalog,
} from '@/lib/organizations-client';
import {
  PermissionChecklist,
  PermissionPresetPicker,
  PermissionSummary,
} from '@/components/organization-permissions-editor';

const roleLabels: Record<OrganizationRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
};

const emptyCatalog: PermissionCatalog = { groups: [], presets: [] };

export default function OrganizationPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [activeId, setActiveId] = useState<string | null>(() => getActiveOrganizationId());
  const [name, setName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePermissions, setInvitePermissions] = useState<string[]>([]);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [editing, setEditing] = useState<OrganizationMember | null>(null);
  const [draftPermissions, setDraftPermissions] = useState<string[]>([]);

  useEffect(() => onActiveOrganizationChange(setActiveId), []);

  const organizationsQuery = useQuery({
    queryKey: ['organizations'],
    queryFn: () => organizationsFetch<Organization[]>('/v1/organizations'),
  });
  const organizations = organizationsQuery.data ?? [];
  const active = organizations.find(organization => organization.id === activeId) ?? organizations[0] ?? null;

  useEffect(() => {
    if (organizations.length === 0) return;
    if (activeId && organizations.some(organization => organization.id === activeId)) return;
    const next = organizations[0].id;
    setActiveOrganizationId(next);
    setActiveId(next);
  }, [activeId, organizations]);

  useEffect(() => {
    setName(active?.name ?? '');
  }, [active?.id, active?.name]);

  const catalogQuery = useQuery({
    queryKey: ['organizations', 'permissions'],
    queryFn: () => organizationsFetch<PermissionCatalog>('/v1/organizations/permissions'),
    staleTime: 5 * 60_000,
  });
  const catalog = catalogQuery.data ?? emptyCatalog;

  const membersQuery = useQuery({
    queryKey: ['organizations', active?.id, 'members'],
    queryFn: () => organizationsFetch<OrganizationMember[]>(`/v1/organizations/${active!.id}/members`),
    enabled: Boolean(active?.id),
  });
  const members = membersQuery.data ?? [];

  const billingQuery = useQuery({
    queryKey: ['organizations', active?.id, 'billing'],
    queryFn: () => organizationsFetch<OrganizationBilling>(`/v1/organizations/${active!.id}/billing`),
    enabled: Boolean(active?.id),
  });

  const canManageMembers = holdsPermission(active?.role, active?.permissions, 'organization.members');
  const canChangeSettings = holdsPermission(active?.role, active?.permissions, 'organization.settings');
  const myPermissions = active?.permissions ?? [];
  // Nobody hands out access they do not hold themselves; owners are exempt.
  const lockedKeys = active?.role === 'owner'
    ? []
    : catalog.groups
      .flatMap(group => group.permissions.map(permission => permission.key))
      .filter(key => !myPermissions.includes(key));

  const selectOrganization = (organizationId: string) => {
    setActiveOrganizationId(organizationId);
    setActiveId(organizationId);
    void queryClient.invalidateQueries();
  };

  const refreshOrganizations = () => {
    void queryClient.invalidateQueries({ queryKey: ['organizations'] });
  };

  const renameMutation = useMutation({
    mutationFn: () =>
      organizationsFetch<Organization>(`/v1/organizations/${active!.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      }),
    onSuccess: () => {
      toast({ title: 'Organization updated', description: 'The new name is saved.' });
      refreshOrganizations();
    },
    onError: (error: Error) =>
      toast({ title: 'Could not rename the organization', description: error.message, variant: 'destructive' }),
  });

  const inviteMutation = useMutation({
    mutationFn: () =>
      organizationsFetch<OrganizationMember[]>(`/v1/organizations/${active!.id}/members`, {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail, role: 'member', permissions: invitePermissions }),
      }),
    onSuccess: (list) => {
      queryClient.setQueryData(['organizations', active?.id, 'members'], list);
      toast({
        title: 'Member added',
        description: `${inviteEmail} can now open this organization with the access you chose.`,
      });
      setInviteEmail('');
      setInvitePermissions([]);
      setInviteOpen(false);
    },
    onError: (error: Error) =>
      toast({ title: 'Could not add the member', description: error.message, variant: 'destructive' }),
  });

  const permissionMutation = useMutation({
    mutationFn: ({ userId, permissions }: { userId: string; permissions: string[] }) =>
      organizationsFetch<OrganizationMember[]>(`/v1/organizations/${active!.id}/members/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ permissions }),
      }),
    onSuccess: (list) => {
      queryClient.setQueryData(['organizations', active?.id, 'members'], list);
      setEditing(null);
      toast({ title: 'Access updated', description: 'That member now has the access you chose.' });
    },
    onError: (error: Error) =>
      toast({ title: 'Could not change the access', description: error.message, variant: 'destructive' }),
  });

  const roleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: OrganizationRole }) =>
      organizationsFetch<OrganizationMember[]>(`/v1/organizations/${active!.id}/members/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      }),
    onSuccess: (list) => queryClient.setQueryData(['organizations', active?.id, 'members'], list),
    onError: (error: Error) =>
      toast({ title: 'Could not change the role', description: error.message, variant: 'destructive' }),
  });

  const removeMutation = useMutation({
    mutationFn: (userId: string) =>
      organizationsFetch<OrganizationMember[]>(`/v1/organizations/${active!.id}/members/${userId}`, {
        method: 'DELETE',
      }),
    onSuccess: (list) => {
      queryClient.setQueryData(['organizations', active?.id, 'members'], list);
      refreshOrganizations();
      toast({ title: 'Member removed' });
    },
    onError: (error: Error) =>
      toast({ title: 'Could not remove the member', description: error.message, variant: 'destructive' }),
  });

  const openEditor = (member: OrganizationMember) => {
    setEditing(member);
    setDraftPermissions(member.permissions);
  };

  if (!organizationsQuery.isLoading && organizations.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader title="Organization" description="Every project lives inside an organization." />
        <p className="rounded-lg border border-card-border bg-card p-6 text-sm text-muted-foreground">
          No organization is available yet. Sign out and back in to have yours created.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Organization"
        description="Everything on the platform belongs to an organization: its projects, its team, its access and its bill."
      />

      {/* Which organization this page manages */}
      <div className="flex flex-col gap-3 rounded-lg border border-card-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-2">
          <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />
          <label htmlFor="organization-page-select" className="sr-only">
            Organization
          </label>
          <select
            id="organization-page-select"
            value={active?.id ?? ''}
            onChange={(event) => selectOrganization(event.target.value)}
            data-testid="select-organization-page"
            className="h-9 min-w-0 rounded-md border border-input bg-background px-2 text-sm sm:min-w-64"
          >
            {organizations.map(organization => (
              <option key={organization.id} value={organization.id}>
                {organization.name}
              </option>
            ))}
          </select>
          {active && (
            <Badge variant="outline" className="shrink-0 text-xs" data-testid="organization-page-role">
              {roleLabels[active.role]}
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {organizations.length} {organizations.length === 1 ? 'organization' : 'organizations'} · each billed on the
          projects inside it
        </p>
      </div>

      {/* What this account may do here */}
      <section className="space-y-4 rounded-lg border border-card-border bg-card p-6" data-testid="section-your-access">
        <div className="flex items-center gap-3">
          <div className="rounded-lg bg-primary/10 p-2">
            <ShieldCheck className="h-4 w-4 text-primary" strokeWidth={2} />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-foreground">Your access</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              What this organization lets you change. Everything else stays readable.
            </p>
          </div>
        </div>
        {catalogQuery.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading permissions…</p>
        ) : (
          <PermissionSummary groups={catalog.groups} value={myPermissions} role={active?.role ?? 'member'} />
        )}
      </section>

      {/* Team and access */}
      <section className="space-y-4 rounded-lg border border-card-border bg-card p-6" data-testid="section-members">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-primary/10 p-2">
              <Users className="h-4 w-4 text-primary" strokeWidth={2} />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-foreground">Members and access</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Choose exactly what each teammate may change across the platform.
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            className="gap-1.5"
            onClick={() => setInviteOpen(true)}
            disabled={!canManageMembers}
            title={canManageMembers ? undefined : 'Your organization has not given you permission to add members'}
            data-testid="button-add-member"
          >
            <Plus className="h-3.5 w-3.5" />
            Add member
          </Button>
        </div>

        {membersQuery.isLoading && <p className="text-sm text-muted-foreground">Loading members…</p>}
        {membersQuery.isError && (
          <p role="alert" className="text-sm text-destructive">
            {(membersQuery.error as Error).message}
          </p>
        )}

        <ul className="divide-y divide-border/60">
          {members.map(member => (
            <li
              key={member.userId}
              className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
              data-testid={`member-${member.userId}`}
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {member.name || member.email || 'Member'}
                </p>
                {member.name && member.email && (
                  <p className="truncate text-xs text-muted-foreground">{member.email}</p>
                )}
                <p className="mt-1 text-xs text-muted-foreground">
                  {member.role === 'owner'
                    ? 'Full access to everything'
                    : member.permissions.length === 0
                      ? 'Read only'
                      : `${member.permissions.length} of ${catalog.groups.flatMap(group => group.permissions).length || '—'} permissions`}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canManageMembers && active?.role === 'owner' ? (
                  <select
                    value={member.role}
                    onChange={(event) =>
                      roleMutation.mutate({ userId: member.userId, role: event.target.value as OrganizationRole })
                    }
                    aria-label={`Role for ${member.email ?? member.userId}`}
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                    data-testid={`select-role-${member.userId}`}
                  >
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                    <option value="owner">Owner</option>
                  </select>
                ) : (
                  <Badge variant="outline" className="text-xs">{roleLabels[member.role]}</Badge>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => openEditor(member)}
                  disabled={!canManageMembers || (member.role === 'owner' && active?.role !== 'owner')}
                  data-testid={`button-permissions-${member.userId}`}
                >
                  Permissions
                </Button>
                {canManageMembers && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => removeMutation.mutate(member.userId)}
                    disabled={removeMutation.isPending}
                    aria-label={`Remove ${member.email ?? member.userId}`}
                    data-testid={`button-remove-${member.userId}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* Organization settings */}
      <section className="space-y-4 rounded-lg border border-card-border bg-card p-6" data-testid="section-organization-settings">
        <div className="flex items-center gap-3">
          <div className="rounded-lg bg-primary/10 p-2">
            <Building2 className="h-4 w-4 text-primary" strokeWidth={2} />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-foreground">Organization settings</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              The name and address every member sees.
            </p>
          </div>
        </div>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            renameMutation.mutate();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="organization-rename">Organization name</Label>
            <Input
              id="organization-rename"
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={!canChangeSettings}
              required
              data-testid="input-organization-rename"
            />
          </div>
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">Organization address</p>
            <p className="font-mono text-xs text-foreground">{active?.slug ?? '—'}</p>
          </div>
          {canChangeSettings ? (
            <Button
              type="submit"
              size="sm"
              disabled={renameMutation.isPending || !name.trim() || name === active?.name}
              data-testid="button-save-organization"
            >
              {renameMutation.isPending ? 'Saving…' : 'Save changes'}
            </Button>
          ) : (
            <p className="text-xs text-muted-foreground">
              Your organization has not given you permission to change its settings.
            </p>
          )}
        </form>
      </section>

      {/* Billing for this organization */}
      <section className="space-y-4 rounded-lg border border-card-border bg-card p-6" data-testid="section-organization-billing">
        <div className="flex items-center gap-3">
          <div className="rounded-lg bg-primary/10 p-2">
            <CreditCard className="h-4 w-4 text-primary" strokeWidth={2} />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-foreground">Billing</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              This organization is billed on the projects inside it, not on how many organizations you own.
            </p>
          </div>
        </div>
        {billingQuery.isLoading && <p className="text-sm text-muted-foreground">Loading this organization's plan…</p>}
        {billingQuery.isError && (
          <p role="alert" className="text-sm text-destructive">
            {(billingQuery.error as Error).message}
          </p>
        )}
        {billingQuery.data && (
          <div className="space-y-3">
            <div className="rounded-md border border-border bg-muted/30 p-4">
              <p className="text-xs text-muted-foreground">Plan covering this organization</p>
              <p className="mt-1 text-lg font-semibold text-foreground">
                {billingQuery.data.plan?.name ?? 'Free'}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {billingQuery.data.plan
                  ? `Keeps ${billingQuery.data.plan.projects} sites active, ${billingQuery.data.plan.customDomains} custom domains and ${formatNumber(billingQuery.data.plan.buildsPerMonth)} builds a month.`
                  : 'Free hosting allowance. Upgrade to run more projects.'}
              </p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {[
                { label: 'Projects', value: billingQuery.data.usage.projects },
                { label: 'Paused', value: billingQuery.data.usage.pausedProjects },
                { label: 'Custom domains', value: billingQuery.data.usage.customDomains },
                { label: 'Builds this month', value: billingQuery.data.usage.buildsThisMonth },
              ].map(item => (
                <div key={item.label} className="rounded-md border border-border px-3 py-2">
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{item.label}</p>
                  <p className="mt-0.5 text-sm font-semibold text-foreground" data-testid={`billing-${item.label.toLowerCase().replaceAll(' ', '-')}`}>
                    {formatNumber(item.value)}
                  </p>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Adding another organization adds no charge. Every project you run inside one counts toward that
              organization's plan.
            </p>
          </div>
        )}
      </section>

      {/* What each permission covers */}
      <section className="space-y-4 rounded-lg border border-card-border bg-card p-6" data-testid="section-permission-reference">
        <div>
          <h2 className="text-sm font-semibold text-foreground">What each permission covers</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Every platform area an organization can grant. Members always keep read access.
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {catalog.groups.map(group => (
            <div key={group.key} className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{group.name}</p>
              <ul className="space-y-1.5">
                {group.permissions.map(permission => (
                  <li key={permission.key} className="text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{permission.name}</span> — {permission.description}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      {/* Add a member */}
      <Dialog
        open={inviteOpen}
        onOpenChange={(open) => {
          setInviteOpen(open);
          if (!open) {
            setInviteEmail('');
            setInvitePermissions([]);
          }
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Add a member</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              inviteMutation.mutate();
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="member-email">AfuCloud account email</Label>
              <Input
                id="member-email"
                type="email"
                value={inviteEmail}
                onChange={(event) => setInviteEmail(event.target.value)}
                placeholder="teammate@company.com"
                required
                data-testid="input-member-email"
              />
            </div>
            <div className="space-y-2">
              <p className="text-xs font-medium text-foreground">Access to give</p>
              <PermissionPresetPicker
                presets={catalog.presets}
                value={invitePermissions}
                onSelect={setInvitePermissions}
              />
              <p className="text-xs text-muted-foreground">
                {invitePermissions.length === 0
                  ? 'Read only until you tick what they may change.'
                  : `${invitePermissions.length} permissions selected.`}
              </p>
            </div>
            <PermissionChecklist
              groups={catalog.groups}
              value={invitePermissions}
              onChange={setInvitePermissions}
              lockedKeys={lockedKeys}
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setInviteOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={inviteMutation.isPending} data-testid="button-confirm-add-member">
                {inviteMutation.isPending ? 'Adding…' : 'Add member'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit one member's access */}
      <Dialog open={Boolean(editing)} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {editing ? `Access for ${editing.name || editing.email || 'this member'}` : 'Access'}
            </DialogTitle>
          </DialogHeader>
          {editing && (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                permissionMutation.mutate({ userId: editing.userId, permissions: draftPermissions });
              }}
            >
              {editing.role === 'owner' ? (
                <p className="text-sm text-muted-foreground">
                  An owner always holds every permission in the organization. Change the role to limit their access.
                </p>
              ) : (
                <>
                  <PermissionPresetPicker
                    presets={catalog.presets}
                    value={draftPermissions}
                    onSelect={setDraftPermissions}
                    disabled={!canManageMembers}
                  />
                  <PermissionChecklist
                    groups={catalog.groups}
                    value={draftPermissions}
                    onChange={setDraftPermissions}
                    disabled={!canManageMembers}
                    lockedKeys={lockedKeys}
                  />
                </>
              )}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={permissionMutation.isPending || editing.role === 'owner' || !canManageMembers}
                  data-testid="button-save-member-permissions"
                >
                  {permissionMutation.isPending ? 'Saving…' : 'Save access'}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
