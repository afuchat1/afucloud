import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { Link } from '@/lib/navigation';
import { Building2, Settings2, UserPlus } from 'lucide-react';
import { organizationsFetch, type Organization, type OrganizationRole } from '@/lib/organizations-client';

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

/**
 * The organization strip above a product page: which organization this page
 * acts in, the access this account holds there, and a way into its settings.
 */
export function OrganizationBar({ organizations, activeId, onSelect, onChanged }: Props) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');

  const active = organizations.find((organization) => organization.id === activeId) ?? null;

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
      void queryClient.invalidateQueries({ queryKey: ['organizations'] });
      onSelect(organization.id);
      onChanged();
    },
    onError: (error: Error) => {
      toast({ title: 'Could not create the organization', description: error.message, variant: 'destructive' });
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
        <Button variant="outline" size="sm" className="gap-1.5" asChild>
          <Link href="/organization" data-testid="link-organization-settings">
            <Settings2 className="h-3.5 w-3.5" />
            Organization settings
          </Link>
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
                Sites, projects and domains belong to the organization. Adding another one costs nothing — you pay for the
                projects inside it.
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
    </div>
  );
}
