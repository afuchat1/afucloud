import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { hostingFetch } from '@/lib/hosting-client';
import { KeyRound, Loader2, Plus, Trash2 } from 'lucide-react';

export type HostingEnvironmentVariable = {
  id: string;
  name: string;
  environment: 'production' | 'preview';
  createdAt?: string | null;
  updatedAt?: string | null;
};

type Props = {
  projectId: string;
};

/**
 * Site owners store the secrets their hosted app needs (database URLs, API
 * keys, signing keys). Values are encrypted on the API and never shown again.
 */
export function HostingEnvVars({ projectId }: Props) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [environment, setEnvironment] = useState<'production' | 'preview'>('production');
  const [removingId, setRemovingId] = useState<string | null>(null);

  const variablesQuery = useQuery({
    queryKey: ['hosting', 'environment-variables', projectId],
    queryFn: () =>
      hostingFetch<HostingEnvironmentVariable[]>(`/v1/hosting/projects/${projectId}/environment-variables`),
  });

  const variables = variablesQuery.data ?? [];
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['hosting', 'environment-variables', projectId] });
  };

  const saveMutation = useMutation({
    mutationFn: () =>
      hostingFetch<HostingEnvironmentVariable>(`/v1/hosting/projects/${projectId}/environment-variables`, {
        method: 'PUT',
        body: JSON.stringify({ name: name.trim(), value, environment }),
      }),
    onSuccess: () => {
      setName('');
      setValue('');
      invalidate();
      toast({
        title: 'Variable saved',
        description: 'Redeploy the site so the next build and your backend use the new value.',
      });
    },
    onError: (error: Error) => {
      toast({ title: 'Could not save the variable', description: error.message, variant: 'destructive' });
    },
  });

  const removeMutation = useMutation({
    mutationFn: (variableId: string) =>
      hostingFetch<{ message: string }>(`/v1/hosting/projects/${projectId}/environment-variables/${variableId}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      setRemovingId(null);
      invalidate();
      toast({ title: 'Variable removed', description: 'Redeploy the site to apply the change.' });
    },
    onError: (error: Error) => {
      setRemovingId(null);
      toast({ title: 'Could not remove the variable', description: error.message, variant: 'destructive' });
    },
  });

  return (
    <section className="space-y-4 border-t border-border pt-5" data-testid="section-project-env-vars">
      <div>
        <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-foreground">
          <KeyRound className="h-4 w-4 text-primary" aria-hidden="true" />
          Environment variables
        </h3>
        <p className="mt-1 text-[12px] font-medium leading-snug text-muted-foreground">
          Add the secrets your app needs at build time and in its backend — database URLs, API keys,
          signing secrets. Values are encrypted and never shown again.
        </p>
      </div>

      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim() || !value) return;
          saveMutation.mutate();
        }}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="env-var-name">Name</Label>
            <Input
              id="env-var-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. DATABASE_URL"
              autoComplete="off"
              spellCheck={false}
              data-testid="input-env-var-name"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="env-var-value">Value</Label>
            <Input
              id="env-var-value"
              type="password"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder="Secret value"
              autoComplete="new-password"
              data-testid="input-env-var-value"
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="env-var-environment">Applies to</Label>
          <select
            id="env-var-environment"
            value={environment}
            onChange={(event) => setEnvironment(event.target.value as 'production' | 'preview')}
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
            data-testid="select-env-var-environment"
          >
            <option value="production">Production</option>
            <option value="preview">Preview</option>
          </select>
        </div>

        <div className="flex justify-end">
          <Button
            type="submit"
            className="gap-1.5"
            disabled={saveMutation.isPending || !name.trim() || !value}
            data-testid="button-save-env-var"
          >
            {saveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {saveMutation.isPending ? 'Saving…' : 'Add variable'}
          </Button>
        </div>
      </form>

      {variablesQuery.isLoading ? (
        <div className="h-12 animate-pulse rounded-md bg-muted" />
      ) : variables.length === 0 ? (
        <p className="rounded-md border border-border bg-muted px-3 py-2.5 text-[12px] font-medium text-muted-foreground">
          No variables yet. Secrets you add here reach your app at build time and in its backend.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border" data-testid="list-env-vars">
          {variables.map((variable) => (
            <li key={variable.id} className="flex items-center gap-3 px-3 py-2.5">
              <span className="min-w-0 flex-1 truncate font-mono text-[12px] font-semibold text-foreground">
                {variable.name}
              </span>
              <Badge className="border-transparent bg-muted text-[11px] text-foreground">
                {variable.environment}
              </Badge>
              <button
                type="button"
                onClick={() => {
                  setRemovingId(variable.id);
                  removeMutation.mutate(variable.id);
                }}
                disabled={removeMutation.isPending && removingId === variable.id}
                aria-label={`Remove ${variable.name}`}
                data-testid={`button-remove-env-var-${variable.name}`}
                className="rounded p-1 text-muted-foreground transition-colors hover:text-destructive disabled:opacity-50"
              >
                {removeMutation.isPending && removingId === variable.id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      {variablesQuery.error && (
        <p className="text-xs text-destructive">{(variablesQuery.error as Error).message}</p>
      )}
    </section>
  );
}
