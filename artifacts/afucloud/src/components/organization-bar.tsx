import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { Building2, Trash2, UserPlus, Users } from 'lucide-react';
import {
  canManageOrganization,
  organizationsFetch,
  type Organization,
  type OrganizationMember,
  type OrganizationRole,
} from '@/lib/organizations-client';

type Props = {
  organizations: Organization[];
  activeId: string | null;
  onSelect: (organizationId: string) => void;
  onChanged: () => void;
};

const roleLabels: Record<OrganizationRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
};

export function OrganizationBar({ organizations, activeId, onSelect, onChanged }: Props) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [teamOpen, setTeamOpen] = useState(false);
  const [name, setName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<OrganizationRole>('member');

  const active = organizations.find((organization) => organization.id === activeId) ?? null;
  const canManage = canManageOrganization(active?.role);

  const membersQuery = useQuery({
    queryKey: ['organizations', activeId, 'members'],
    queryFn: () => organizationsFetch<OrganizationMember[]>(`/v1/organizations/${activeId}/members`),
    enabled: teamOpen && Boolean(activeId),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['organizations'] });
    onChanged();
  };

  const createMutation = useMutation({
    mutationFn: () =>
      organizationsFetch<Organization>('/v1/organizations', {
        method: 'POST',
        body: JSON.stringify({ name }),
      }),
    onSuccess: (organization) => {
      toast({ title: 'Organization created', description: `${organization.name} is ready.` });
      setCreateOpen(false);
      setName('');
      onSelect(organization.id);
      refresh();
    },
    onError: (error: Error) => {
      toast({ title: 'Could not create the organization', description: error.message, variant: 'destructive' });
    },
  });

  const inviteMutation = useMutation({
    mutationFn: () =>
      organizationsFetch<OrganizationMember[]>(`/v1/organizations/${activeId}/members`, {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
      }),
    onSuccess: (members) => {
      queryClient.setQueryData(['organizations', activeId, 'members'], members);
      toast({ title: 'Member added', description: `${inviteEmail} can now open this organization.` });
      setInviteEmail('');
      setInviteRole('member');
    },
    onError: (error: Error) => {
      toast({ title: 'Could not add the member', description: error.message, variant: 'destructive' });
    },
  });

  const roleMutation = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: OrganizationRole }) =>
      organizationsFetch<OrganizationMember[]>(`/v1/organizations/${activeId}/members/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      }),
    onSuccess: (members) => queryClient.setQueryData(['organizations', activeId, 'members'], members),
    onError: (error: Error) => {
      toast({ title: 'Could not change the role', description: error.message, variant: 'destructive' });
    },
  });

  const removeMutation = useMutation({
    mutationFn: (userId: string) =>
      organizationsFetch<OrganizationMember[]>(`/v1/organizations/${activeId}/members/${userId}`, {
        method: 'DELETE',
      }),
    onSuccess: (members) => {
      queryClient.setQueryData(['organizations', activeId, 'members'], members);
      refresh();
    },
    onError: (error: Error) => {
      toast({ title: 'Could not remove the member', description: error.message, variant: 'destructive' });
    },
  });

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-card-border bg-card p-3 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Building2 className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="sr-only">Organization</span>
        <select
          value={activeId ?? ''}
          onChange={(event) => onSelect(event.target.value)}
          aria-label="Organization"
          data-testid="select-organization"
          className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm sm:max-w-xs"
        >
          {organizations.length === 0 && <option value="">Loading organizations…</option>}
          {organizations.map((organization) => (
            <option key={organization.id} value={organization.id}>
              {organization.name}
            </option>
          ))}
        </select>
        {active && (
          <Badge variant="outline" className="shrink-0 text-xs" data-testid="organization-role">
            {roleLabels[active.role]}
          </Badge>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5"
          onClick={() => setTeamOpen(true)}
          disabled={!active}
          data-testid="button-organization-team"
        >
          <Users className="h-3.5 w-3.5" />
          Team
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="gap-1.5"
          onClick={() => setCreateOpen(true)}
          data-testid="button-new-organization"
        >
          <UserPlus className="h-3.5 w-3.5" />
          New organization
        </Button>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New organization</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              createMutation.mutate();
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="organization-name">Organization name</Label>
              <Input
                id="organization-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Acme Studio"
                required
                data-testid="input-organization-name"
              />
              <p className="text-xs text-muted-foreground">
                Sites, builds, previews and domains in this organization are shared with its members.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={createMutation.isPending} data-testid="button-create-organization">
                {createMutation.isPending ? 'Creating…' : 'Create organization'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={teamOpen} onOpenChange={setTeamOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{active ? `${active.name} members` : 'Members'}</DialogTitle>
          </DialogHeader>

          {canManage && (
            <form
              className="space-y-2 rounded-md border border-border p-3"
              onSubmit={(event) => {
                event.preventDefault();
                inviteMutation.mutate();
              }}
            >
              <Label htmlFor="member-email">Add a member</Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id="member-email"
                  type="email"
                  value={inviteEmail}
                  onChange={(event) => setInviteEmail(event.target.value)}
                  placeholder="teammate@company.com"
                  required
                  data-testid="input-member-email"
                />
                <select
                  value={inviteRole}
                  onChange={(event) => setInviteRole(event.target.value as OrganizationRole)}
                  aria-label="Member role"
                  className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                  data-testid="select-member-role"
                >
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                  {active?.role === 'owner' && <option value="owner">Owner</option>}
                </select>
                <Button type="submit" disabled={inviteMutation.isPending} data-testid="button-add-member">
                  {inviteMutation.isPending ? 'Adding…' : 'Add'}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Members can view builds and previews. Admins can also deploy and change settings.
              </p>
            </form>
          )}

          <div className="space-y-2">
            {membersQuery.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading members…</p>
            ) : (
              (membersQuery.data ?? []).map((member) => (
                <div
                  key={member.userId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{member.name || member.email || 'Member'}</p>
                    {member.name && member.email && (
                      <p className="truncate text-xs text-muted-foreground">{member.email}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {canManage ? (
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
                        {active?.role === 'owner' && <option value="owner">Owner</option>}
                      </select>
                    ) : (
                      <Badge variant="outline" className="text-xs">{roleLabels[member.role]}</Badge>
                    )}
                    {canManage && (
                      <Button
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
                </div>
              ))
            )}
            {membersQuery.error && (
              <p className="text-sm text-destructive">{(membersQuery.error as Error).message}</p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
