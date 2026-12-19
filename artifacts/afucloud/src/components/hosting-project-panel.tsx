import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { formatDate } from '@/lib/utils';
import { API_BASE } from '@/lib/api-base';
import { customFetchResponse } from '@workspace/api-client-react';
import { ExternalLink, RefreshCw, Terminal } from 'lucide-react';

export type HostingDeployment = {
  id: string;
  status: string;
  environment: string;
  branch: string;
  commitSha?: string | null;
  commitMessage: string | null;
  deploymentUrl: string | null;
  errorMessage?: string | null;
  createdAt: string;
};

export type HostingProject = {
  id: string;
  name: string;
  repositoryFullName: string;
  productionBranch: string;
  latestDeployment: HostingDeployment | null;
};

export const statusStyles: Record<string, string> = {
  success: 'border-transparent bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
  building: 'border-transparent bg-amber-500/15 text-amber-600 dark:text-amber-400',
  queued: 'border-transparent bg-muted text-muted-foreground',
  failure: 'border-transparent bg-destructive/15 text-destructive',
  canceled: 'border-transparent bg-muted text-muted-foreground',
};

const activeStatuses = ['queued', 'building'];

type DeploymentLog = {
  sequence: number;
  level: string;
  stage: string;
  message: string;
  createdAt: string | null;
};

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await customFetchResponse(`${API_BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

type Props = {
  project: HostingProject | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeploy: (projectId: string) => void;
  deploying: boolean;
};

export function HostingProjectPanel({ project, open, onOpenChange, onDeploy, deploying }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const deploymentsQuery = useQuery({
    queryKey: ['hosting', 'deployments', project?.id],
    queryFn: () => jsonFetch<HostingDeployment[]>(`/v1/hosting/projects/${project!.id}/deployments`),
    enabled: open && Boolean(project),
    refetchInterval: (query) =>
      (query.state.data ?? []).some((item) => activeStatuses.includes(item.status)) ? 5000 : false,
  });

  const deployments = deploymentsQuery.data ?? [];
  const selected = deployments.find((item) => item.id === selectedId) ?? deployments[0] ?? null;
  const isActive = selected ? activeStatuses.includes(selected.status) : false;

  const logsQuery = useQuery({
    queryKey: ['hosting', 'logs', selected?.id],
    queryFn: () =>
      jsonFetch<{ logs: DeploymentLog[]; source: string }>(`/v1/hosting/deployments/${selected!.id}/logs`),
    enabled: open && Boolean(selected?.id),
    refetchInterval: isActive ? 4000 : false,
  });

  const logs = logsQuery.data?.logs ?? [];

  useEffect(() => {
    if (open) setSelectedId(null);
  }, [open, project?.id]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: 'end' });
  }, [logs.length, selected?.id]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{project?.name ?? 'Site'}</DialogTitle>
        </DialogHeader>

        {project && (
          <div className="space-y-5">
            <div className="space-y-1">
              <p className="truncate text-sm text-muted-foreground">{project.repositoryFullName}</p>
              <p className="text-xs text-muted-foreground">Branch {project.productionBranch}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={() => onDeploy(project.id)}
                disabled={deploying}
                data-testid="button-panel-deploy"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {deploying ? 'Queueing…' : 'Deploy'}
              </Button>
              {selected?.deploymentUrl && (
                <Button size="sm" variant="outline" className="gap-1.5" asChild>
                  <a href={selected.deploymentUrl} target="_blank" rel="noreferrer">
                    Open site
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </Button>
              )}
            </div>

            <div className="space-y-2">
              <h4 className="text-sm font-medium">Deployments</h4>
              {deploymentsQuery.isLoading ? (
                <div className="h-16 animate-pulse rounded-md border border-border bg-muted/40" />
              ) : deployments.length === 0 ? (
                <p className="text-sm text-muted-foreground">No deployments yet. Deploy to start the first build.</p>
              ) : (
                <ul className="divide-y divide-border rounded-md border border-border">
                  {deployments.map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(item.id)}
                        className={`flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/50 ${
                          item.id === selected?.id ? 'bg-muted/60' : ''
                        }`}
                        data-testid={`deployment-${item.id}`}
                      >
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-foreground">
                            {item.commitMessage || item.branch}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {item.environment} · {formatDate(item.createdAt)}
                          </span>
                        </span>
                        <Badge className={statusStyles[item.status] ?? statusStyles.queued}>{item.status}</Badge>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {deploymentsQuery.error && (
                <p className="text-xs text-destructive">{(deploymentsQuery.error as Error).message}</p>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-muted-foreground" />
                <h4 className="text-sm font-medium">Build logs</h4>
                {isActive && <span className="text-xs text-muted-foreground">Live</span>}
              </div>
              {selected?.errorMessage && (
                <p className="text-xs text-destructive">{selected.errorMessage}</p>
              )}
              <div
                className="max-h-64 overflow-y-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground"
                data-testid="deployment-logs"
              >
                {!selected ? (
                  <p className="text-muted-foreground">Select a deployment to read its build output.</p>
                ) : logsQuery.isLoading ? (
                  <p className="text-muted-foreground">Loading logs…</p>
                ) : logsQuery.error ? (
                  <p className="text-destructive">{(logsQuery.error as Error).message}</p>
                ) : logs.length === 0 ? (
                  <p className="text-muted-foreground">
                    {isActive ? 'Waiting for build output…' : 'No logs were recorded for this deployment.'}
                  </p>
                ) : (
                  <>
                    {logs.map((log) => (
                      <p key={log.sequence} className={log.level === 'error' ? 'text-destructive' : undefined}>
                        <span className="text-muted-foreground">[{log.stage}]</span> {log.message}
                      </p>
                    ))}
                    <div ref={logEndRef} />
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
