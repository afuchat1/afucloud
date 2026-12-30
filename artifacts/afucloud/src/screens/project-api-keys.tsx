import { useState } from 'react';
import { useParams, Link } from '@/lib/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetProject,
  useListApiKeys,
  useCreateApiKey,
  useRevokeApiKey,
  getListApiKeysQueryKey,
} from '@workspace/api-client-react';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { API_BASE } from '@/lib/api-base';
import { customFetchResponse } from '@workspace/api-client-react';
import { formatDate } from '@/lib/utils';
import { ArrowLeft, Key, Plus, Trash2, Copy, Check, Eye, EyeOff, LoaderCircle } from 'lucide-react';

type RequestLogEntry = { id: string; method: string; path: string; status: number | null; createdAt: string };
type RequestLog = { total: number; requests: RequestLogEntry[] };

const SCOPES = ['images:read', 'images:write', 'images:delete', 'projects:read'];
const ENV_COLORS: Record<string, string> = {
  development: 'bg-yellow-100 text-yellow-700 border-yellow-200 dark:bg-yellow-950/50 dark:text-yellow-200 dark:border-yellow-800',
  production: 'bg-green-100 text-green-700 border-green-200 dark:bg-green-950/50 dark:text-green-200 dark:border-green-800',
  testing: 'bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-200 dark:border-blue-800',
};

export default function ProjectApiKeysPage() {
  const params = useParams();
  const projectId = params.id!;
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [showCreate, setShowCreate] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyEnv, setNewKeyEnv] = useState('development');
  const [newKeyScopes, setNewKeyScopes] = useState<string[]>(['images:read', 'images:write']);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [secretVisible, setSecretVisible] = useState(false);
  const [copied, setCopied] = useState(false);
  const [requestsFor, setRequestsFor] = useState<{ id: string; name: string } | null>(null);
  const [requestLog, setRequestLog] = useState<RequestLog | null>(null);
  const [requestsBusy, setRequestsBusy] = useState(false);

  const { data: project } = useGetProject(projectId);
  const { data: keys = [], isLoading } = useListApiKeys(projectId);
  const createMutation = useCreateApiKey();
  const revokeMutation = useRevokeApiKey();

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    createMutation.mutate(
      { projectId, data: { name: newKeyName, environment: newKeyEnv as any, scopes: newKeyScopes } },
      {
        onSuccess: (data: any) => {
          setCreatedSecret(data.secret);
          setShowCreate(false);
          setNewKeyName('');
          queryClient.invalidateQueries({ queryKey: getListApiKeysQueryKey(projectId) });
        },
        onError: (err: any) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
      }
    );
  };

  const handleRevoke = (keyId: string, keyName: string) => {
    if (!confirm(`Revoke API key "${keyName}"? This cannot be undone.`)) return;
    revokeMutation.mutate(
      { projectId, id: keyId },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListApiKeysQueryKey(projectId) });
          toast({ title: 'API key revoked', description: `"${keyName}" has been permanently revoked` });
        },
        onError: (err: any) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
      }
    );
  };

  const openRequests = async (key: any) => {
    setRequestsFor({ id: key.id, name: key.name });
    setRequestLog(null);
    setRequestsBusy(true);
    try {
      const response = await customFetchResponse(`${API_BASE}/v1/projects/${projectId}/api-keys/${key.id}/requests`);
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
      setRequestLog({ total: Number(body.total ?? 0), requests: Array.isArray(body.requests) ? body.requests : [] });
    } catch (error: any) {
      toast({ title: 'Could not load requests', description: error.message, variant: 'destructive' });
    } finally {
      setRequestsBusy(false);
    }
  };

  const handleCopy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const toggleScope = (scope: string) => {
    setNewKeyScopes(prev =>
      prev.includes(scope) ? prev.filter(s => s !== scope) : [...prev, scope]
    );
  };

  return (
    <div className="space-y-6">
      <Link href={`/projects/detail?id=${projectId}`}>
        <Button variant="ghost" size="sm" className="gap-2 -ml-2">
          <ArrowLeft className="h-4 w-4" />
          Back to {project?.name || 'Project'}
        </Button>
      </Link>

      <PageHeader
        title="API Keys"
        description="Create and manage project credentials."
        actions={
          <Button onClick={() => setShowCreate(true)} className="gap-2">
            <Plus className="h-4 w-4" />
            Create API Key
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-card-border bg-card px-4 py-3">
        <span className="text-sm font-medium text-muted-foreground">Project ID</span>
        <code className="min-w-0 flex-1 truncate rounded bg-muted px-2.5 py-1.5 font-mono text-xs text-foreground">{projectId}</code>
        <Button variant="outline" size="sm" className="shrink-0 gap-2" onClick={() => handleCopy(projectId)}>
          {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>

      {/* Revealed secret — show once */}
      {createdSecret && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-5 space-y-3 dark:border-amber-900 dark:bg-amber-950/40">
          <div className="flex items-start gap-3">
            <div className="rounded-lg bg-amber-100 p-2 shrink-0 mt-0.5 dark:bg-amber-900/60">
              <Key className="h-4 w-4 text-amber-600 dark:text-amber-300" strokeWidth={2} />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-100">Save your API key now</p>
              <p className="text-xs text-amber-700 mt-0.5 dark:text-amber-200">
                This is the only time you'll see this key. Store it somewhere safe.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0 rounded-md border border-amber-200 bg-background px-3 py-2 font-mono text-xs text-foreground overflow-hidden dark:border-amber-800">
              {secretVisible ? createdSecret : '•'.repeat(Math.min(createdSecret.length, 48))}
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              onClick={() => setSecretVisible(v => !v)}
            >
              {secretVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              onClick={() => handleCopy(createdSecret)}
            >
              {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
            </Button>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="text-xs text-amber-700 hover:text-amber-900 h-7 dark:text-amber-200 dark:hover:text-amber-100"
            onClick={() => setCreatedSecret(null)}
          >
            I've saved my key, dismiss this
          </Button>
        </div>
      )}

      {/* Keys table */}
      <div className="rounded-lg border border-card-border bg-card">
        {isLoading ? (
          <div className="space-y-px p-4">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="h-14 rounded bg-muted animate-pulse" />
            ))}
          </div>
        ) : keys.length === 0 ? (
          <div className="py-16 text-center">
            <div className="mx-auto h-10 w-10 rounded-full bg-muted flex items-center justify-center mb-3">
              <Key className="h-5 w-5 text-muted-foreground/50" strokeWidth={1.5} />
            </div>
            <p className="text-sm font-medium text-foreground">No API keys yet</p>
            <p className="text-xs text-muted-foreground mt-1 mb-4">Create your first key to start making API requests</p>
            <Button onClick={() => setShowCreate(true)} size="sm" className="gap-2">
              <Plus className="h-3.5 w-3.5" />
              Create API Key
            </Button>
          </div>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-card-border">
                <th className="text-left px-5 py-3 text-xs font-medium text-muted-foreground">Name</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-muted-foreground">Environment</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-muted-foreground">Prefix</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-muted-foreground">Scopes</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-muted-foreground">Requests</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-muted-foreground">Last used</th>
                <th className="text-left px-5 py-3 text-xs font-medium text-muted-foreground">Created</th>
                <th className="px-5 py-3" />
              </tr>
            </thead>
            <tbody>
              {(keys as any[]).map((key: any) => (
                <tr key={key.id} className="border-b border-card-border/50 last:border-0 hover:bg-muted/30 transition-colors">
                  <td className="px-5 py-3.5 font-medium text-foreground">{key.name}</td>
                  <td className="px-5 py-3.5">
                    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${ENV_COLORS[key.environment] || 'bg-muted text-muted-foreground'}`}>
                      {key.environment}
                    </span>
                  </td>
                  <td className="px-5 py-3.5">
                    <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-mono text-foreground">
                      {key.prefix}…
                    </code>
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="flex flex-wrap gap-1">
                      {(key.scopes || []).map((s: string) => (
                        <span key={s} className="rounded bg-primary/8 px-1.5 py-0.5 text-[10px] font-mono text-primary">
                          {s}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-5 py-3.5">
                    <button
                      type="button"
                      className="text-xs font-medium text-foreground underline-offset-2 hover:underline disabled:no-underline disabled:text-muted-foreground"
                      onClick={() => openRequests(key)}
                      data-testid={`view-requests-${key.id}`}
                    >
                      {typeof key.requestCount === 'number' ? key.requestCount.toLocaleString() : '0'}
                    </button>
                  </td>
                  <td className="px-5 py-3.5 text-muted-foreground text-xs">
                    {key.lastUsedAt ? formatDate(key.lastUsedAt) : 'Never'}
                  </td>
                  <td className="px-5 py-3.5 text-muted-foreground text-xs">{formatDate(key.createdAt)}</td>
                  <td className="px-5 py-3.5">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      onClick={() => handleRevoke(key.id, key.name)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>

      {/* Recent requests for one key */}
      <Dialog open={!!requestsFor} onOpenChange={open => { if (!open) { setRequestsFor(null); setRequestLog(null); } }}>
        <DialogContent className="w-[calc(100%-1rem)] max-w-2xl p-4 sm:p-6">
          <DialogHeader>
            <DialogTitle className="min-w-0 break-all">Requests · {requestsFor?.name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              {requestLog
                ? `${requestLog.total.toLocaleString()} authenticated request${requestLog.total === 1 ? '' : 's'} recorded. Showing the latest ${requestLog.requests.length}.`
                : 'Loading recorded requests…'}
            </p>
            {requestsBusy ? (
              <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
                <LoaderCircle className="h-4 w-4 animate-spin" />
                Loading requests…
              </div>
            ) : requestLog && requestLog.requests.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
                No requests yet. Requests appear here as soon as this key is used.
              </div>
            ) : (
              <div className="max-h-[50vh] divide-y divide-border overflow-y-auto rounded-lg border border-border">
                {requestLog?.requests.map(entry => (
                  <div key={entry.id} className="flex items-center gap-3 px-3 py-2 text-xs">
                    <span className="w-12 shrink-0 font-mono font-semibold text-foreground">{entry.method}</span>
                    <code className="min-w-0 flex-1 truncate text-muted-foreground">{entry.path}</code>
                    <span className={entry.status && entry.status >= 400 ? 'text-destructive' : 'text-muted-foreground'}>
                      {entry.status ?? '—'}
                    </span>
                    <span className="shrink-0 text-muted-foreground">{formatDate(entry.createdAt)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Help */}
      <div className="rounded-lg border border-card-border bg-card p-5 text-sm text-muted-foreground leading-relaxed space-y-1">
        <p className="font-medium text-foreground text-xs uppercase tracking-wider">Usage</p>
        <p>Include your API key in the <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">Authorization</code> header:</p>
        <code className="block rounded bg-muted px-3 py-2 font-mono text-xs mt-2">
          Authorization: Bearer {'<your-api-key>'}
        </code>
      </div>

      {/* Create dialog */}
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create API Key</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-5 mt-2">
            <div className="space-y-2">
              <Label htmlFor="keyName">Key name</Label>
              <Input
                id="keyName"
                placeholder="e.g. Production server"
                value={newKeyName}
                onChange={e => setNewKeyName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label>Environment</Label>
              <Select value={newKeyEnv} onValueChange={setNewKeyEnv}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="development">Development</SelectItem>
                  <SelectItem value="production">Production</SelectItem>
                  <SelectItem value="testing">Testing</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Permissions</Label>
              <div className="grid grid-cols-2 gap-2">
                {SCOPES.map(scope => (
                  <label
                    key={scope}
                    className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs cursor-pointer transition-colors ${
                      newKeyScopes.includes(scope)
                        ? 'border-primary/40 bg-primary/5 text-primary'
                        : 'border-border text-muted-foreground hover:border-primary/30'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={newKeyScopes.includes(scope)}
                      onChange={() => toggleScope(scope)}
                    />
                    <span className={`h-3.5 w-3.5 rounded border flex items-center justify-center shrink-0 ${
                      newKeyScopes.includes(scope) ? 'border-primary bg-primary' : 'border-muted-foreground/30'
                    }`}>
                      {newKeyScopes.includes(scope) && <Check className="h-2 w-2 text-white" strokeWidth={3} />}
                    </span>
                    <code>{scope}</code>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="ghost" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button type="submit" disabled={createMutation.isPending || !newKeyName.trim()}>
                {createMutation.isPending ? 'Creating…' : 'Create key'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
