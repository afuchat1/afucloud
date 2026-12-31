import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import {
  deploymentStatusLabel,
  hostingFetch,
  isDeploymentActive,
  siteUrlFor,
  statusStyles,
} from '@/lib/hosting-client';
import { cn, formatDateTime } from '@/lib/utils';
import { LIVE_REFETCH_MS } from '@/lib/live-query';
import { HostingBuildsTab } from '@/components/hosting-builds-tab';
import { HostingPreviewTab } from '@/components/hosting-preview-tab';
import { HostingDomainsTab } from '@/components/hosting-domains-tab';
import { HostingSettingsTab } from '@/components/hosting-settings-tab';
import { AlertCircle, Check, Clock, Copy, ExternalLink, Loader2, Play, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

export { statusStyles };

export type HostingDeployment = {
  id: string;
  status: string;
  environment: string;
  trigger?: string;
  branch: string;
  commitSha?: string | null;
  commitMessage: string | null;
  deploymentUrl: string | null;
  previewUrl?: string | null;
  errorMessage?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
};

export type HostingProject = {
  id: string;
  name: string;
  repositoryFullName: string;
  productionBranch: string;
  providerProjectName?: string | null;
  /** Where the site runs: Cloudflare, or AfuCloud's own server. */
  provider?: string | null;
  /** `static`, `worker`, `node` or `python`, which decides where it can run. */
  runtime?: string | null;
  /** Readable AfuCloud address of the site, e.g. `preview-honeybee.afuchat.com`. */
  platformHostname?: string | null;
  previewDeploymentsEnabled?: boolean;
  framework?: string | null;
  rootDirectory?: string | null;
  installCommand?: string | null;
  buildCommand?: string | null;
  outputDirectory?: string | null;
  /** Set when the plan no longer allows the site to keep deploying. */
  pausedAt?: string | null;
  pauseReason?: string | null;
  latestDeployment: HostingDeployment | null;
};

type Props = {
  project: HostingProject | null;
  open: boolean;
  initialTab?: string;
  onOpenChange: (open: boolean) => void;
  onDeploy: (projectId: string) => void;
  deploying: boolean;
  onResume?: (projectId: string) => void;
  resuming?: boolean;
  onDelete?: () => void;
};

const panelTabs = [
  { key: 'builds', label: 'Build Logs', testId: 'tab-builds' },
  { key: 'preview', label: 'Preview', testId: 'tab-preview' },
  { key: 'domains', label: 'Domains', testId: 'tab-domains' },
  { key: 'settings', label: 'Settings', testId: 'tab-settings' },
] as const;

function formatDuration(start?: string | null, end?: string | null): string {
  if (!start || !end) return '—';
  const ms = new Date(end).getTime() - new Date(start).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  return minutes > 0 ? `${minutes}m ${total % 60}s` : `${total}s`;
}

function MetaRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-3">
      <span className="w-[104px] shrink-0 text-[12px] font-medium text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 text-[13px] font-semibold text-foreground">{children}</span>
    </div>
  );
}

export function HostingProjectPanel({
  project,
  open,
  initialTab,
  onOpenChange,
  onDeploy,
  deploying,
  onResume,
  resuming,
  onDelete,
}: Props) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState('builds');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [autoDeploy, setAutoDeploy] = useState(project?.previewDeploymentsEnabled !== false);

  const autoDeployMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      hostingFetch<{ previewDeploymentsEnabled?: boolean }>(`/v1/hosting/projects/${project!.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ previewDeploymentsEnabled: enabled }),
      }),
    onSuccess: (_updated, enabled) => {
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'projects'] });
      toast({
        title: enabled ? 'Auto-deploy on' : 'Auto-deploy off',
        description: enabled
          ? 'Pull requests and branch updates now deploy a preview automatically.'
          : 'Only manual deploys and production branch updates deploy this site.',
      });
    },
    onError: (error: Error, enabled: boolean) => {
      setAutoDeploy(!enabled);
      toast({ title: 'Could not change auto-deploy', description: error.message, variant: 'destructive' });
    },
  });

  const deploymentsQuery = useQuery({
    queryKey: ['hosting', 'deployments', project?.id],
    queryFn: () => hostingFetch<HostingDeployment[]>(`/v1/hosting/projects/${project!.id}/deployments`),
    enabled: open && Boolean(project),
    refetchInterval: (query) =>
      (query.state.data ?? []).some((item) => isDeploymentActive(item.status)) ? 4000 : LIVE_REFETCH_MS,
  });

  const deployments = deploymentsQuery.data ?? [];
  const selected = deployments.find((item) => item.id === selectedId) ?? deployments[0] ?? null;
  const ready = deployments.find((item) => item.status === 'ready' || item.status === 'success') ?? null;
  const siteUrl = siteUrlFor(project?.providerProjectName, Boolean(ready), project?.platformHostname);
  const openUrl = siteUrl;

  useEffect(() => {
    if (open) {
      setSelectedId(null);
      setTab(initialTab ?? 'builds');
      setAutoDeploy(project?.previewDeploymentsEnabled !== false);
    }
  }, [open, project?.id, project?.previewDeploymentsEnabled, initialTab]);

  // Once the deployment being watched finishes, show the live site instead of
  // leaving the customer on the log tail.
  const latestStatus = deployments[0]?.status ?? null;
  const previousStatus = useRef<string | null>(null);
  useEffect(() => {
    const before = previousStatus.current;
    previousStatus.current = latestStatus;
    if (!open || !before) return;
    if (isDeploymentActive(before) && (latestStatus === 'ready' || latestStatus === 'success')) {
      setTab('preview');
    }
  }, [open, latestStatus]);

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: 'Copied', description: value });
    } catch {
      toast({ title: 'Copy failed', description: 'Select the URL and copy it manually.', variant: 'destructive' });
    }
  };

  const status = selected?.status ?? project?.latestDeployment?.status ?? null;
  const failed = status === 'failed' || status === 'failure';
  const active = isDeploymentActive(status);
  const live = status === 'ready' || status === 'success';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="deployment-details-panel"
        className={cn(
          // The whole panel is the single scroll region, so its content flows
          // like a page instead of scrolling inside a small card.
          'flex flex-col gap-0 overflow-y-auto overscroll-contain rounded-none border-0 bg-card p-0 text-foreground',
          // Mobile: a full-screen page with room for every row and button.
          'inset-0 left-0 top-0 h-[100dvh] max-h-[100dvh] w-full max-w-none translate-x-0 translate-y-0',
          // Desktop: a wide, tall panel that keeps the same single scroll.
          'sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-[92vh] sm:max-h-[92vh] sm:max-w-5xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:border sm:border-border',
        )}
      >
        <div className="flex items-start gap-3 border-b border-border px-4 py-4 pr-12 sm:px-6">
          <span
            className={cn(
              'mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md',
              live
                ? 'bg-[#07965B] text-white'
                : failed
                  ? 'bg-[#FF3B30] text-white'
                  : active
                    ? 'bg-[#F59E0B] text-white'
                    : 'bg-muted text-muted-foreground',
            )}
          >
            {live ? (
              <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden="true" />
            ) : failed ? (
              <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
            ) : active ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-[22px] font-bold leading-tight tracking-tight text-foreground">
              Deployment Details
            </DialogTitle>
            <p className="mt-1 truncate text-[12px] font-medium text-muted-foreground">
              {project?.name ?? 'Site'} · {project?.repositoryFullName ?? ''}
            </p>
          </div>
          {status && (
            <Badge className={cn('mt-0.5 shrink-0', statusStyles[status] ?? statusStyles.queued)}>
              {deploymentStatusLabel(status)}
            </Badge>
          )}
        </div>

        {project && (
          <>
            {project.pausedAt && (
              <div
                data-testid="panel-site-paused"
                className="flex flex-wrap items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-3 text-[12px] font-medium text-foreground sm:px-6"
              >
                <span>
                  This site is paused, so it is not serving: its address answers with a paused page until you resume it.
                </span>
                {(project.pauseReason === 'plan_limit' || project.pauseReason === 'plan_expired') && (
                  <a
                    href="/#pricing"
                    className="inline-flex items-center rounded-md border border-input px-2.5 py-1 text-[11px] font-semibold text-foreground transition-colors hover:bg-muted"
                  >
                    View plans
                  </a>
                )}
                {onResume && (
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 gap-1.5 px-2.5 text-[11px]"
                    onClick={() => onResume(project.id)}
                    disabled={resuming}
                    data-testid="button-panel-resume-site"
                  >
                    {resuming ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                    {resuming ? 'Resuming…' : 'Resume site'}
                  </Button>
                )}
              </div>
            )}
            <div className="border-b border-border px-4 py-4 sm:px-6">
              <div className="grid grid-cols-1 gap-x-8 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
                <MetaRow label="Project">{project.name}</MetaRow>
                <MetaRow label="Status">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 font-semibold',
                      failed ? 'text-destructive' : live ? 'text-primary' : 'text-amber-600 dark:text-amber-400',
                    )}
                  >
                    {live && <Check className="h-3 w-3" aria-hidden="true" />}
                    {status ? deploymentStatusLabel(status) : 'Not deployed'}
                  </span>
                </MetaRow>
                <MetaRow label="Branch">
                  <span className="inline-flex items-center gap-1">
                    {selected?.branch ?? project.productionBranch}
                  </span>
                </MetaRow>
                <MetaRow label="Deployed At">
                  {selected ? formatDateTime(selected.completedAt ?? selected.createdAt) : '—'}
                </MetaRow>
                <MetaRow label="Environment">{selected?.environment ?? 'production'}</MetaRow>
                <MetaRow label="Duration">{formatDuration(selected?.startedAt, selected?.completedAt)}</MetaRow>
                <MetaRow label="Commit">
                  <span className="font-mono text-[11px]">
                    {selected?.commitSha ? selected.commitSha.slice(0, 7) : '—'}
                  </span>
                </MetaRow>
                <MetaRow label="URL">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span
                      className={cn('min-w-0 break-all font-mono text-[11px]', openUrl ? 'text-primary' : 'text-muted-foreground')}
                      data-testid="site-url"
                    >
                      {openUrl ?? 'No live URL yet'}
                    </span>
                    {openUrl && (
                      <>
                        <button
                          type="button"
                          onClick={() => copy(openUrl)}
                          title="Copy site URL"
                          aria-label="Copy site URL"
                          data-testid="button-copy-site-url"
                          className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                        >
                          <Copy className="h-3 w-3" aria-hidden="true" />
                        </button>
                        <a
                          href={openUrl}
                          target="_blank"
                          rel="noreferrer"
                          title="Open site"
                          aria-label="Open site"
                          data-testid="link-open-site"
                          className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                        >
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      </>
                    )}
                  </span>
                </MetaRow>
              </div>

              <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-border bg-muted px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-[13px] font-semibold text-foreground">Auto-deploy</p>
                  <p className="text-[12px] font-medium leading-snug text-muted-foreground">
                    Deploy every pull request and branch update automatically.
                  </p>
                </div>
                <Switch
                  checked={autoDeploy}
                  onCheckedChange={(checked) => {
                    setAutoDeploy(checked);
                    autoDeployMutation.mutate(checked);
                  }}
                  disabled={autoDeployMutation.isPending}
                  aria-label="Auto-deploy on pull requests and branch updates"
                  data-testid="switch-auto-deploy"
                />
              </div>
            </div>

            <div
              className="sticky top-0 z-10 flex items-center gap-5 border-b border-border bg-card px-4 sm:px-6"
              role="tablist"
              aria-label="Deployment views"
            >
              {panelTabs.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.key}
                  onClick={() => setTab(item.key)}
                  data-testid={item.testId}
                  className={cn(
                    '-mb-px border-b-2 py-3 text-[14px] font-semibold transition-colors',
                    tab === item.key
                      ? 'border-primary text-foreground'
                      : 'border-transparent text-muted-foreground hover:text-foreground',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="px-4 py-4 sm:px-6 sm:py-5">
              {tab === 'builds' && (
                <HostingBuildsTab
                  projectId={project.id}
                  providerProjectName={project.providerProjectName ?? null}
                  platformHostname={project.platformHostname ?? null}
                  deployments={deployments}
                  loading={deploymentsQuery.isLoading}
                  error={deploymentsQuery.error ? (deploymentsQuery.error as Error).message : null}
                  selected={selected}
                  onSelect={setSelectedId}
                  onDeploy={() => onDeploy(project.id)}
                  deploying={deploying}
                />
              )}
              {tab === 'preview' && (
                <HostingPreviewTab
                  siteUrl={siteUrl}
                  status={selected?.status ?? null}
                  onDeploy={() => onDeploy(project.id)}
                  deploying={deploying}
                />
              )}
              {tab === 'domains' && <HostingDomainsTab projectId={project.id} />}
              {tab === 'settings' && (
                <HostingSettingsTab
                  project={project}
                  onSaved={() => queryClient.invalidateQueries({ queryKey: ['hosting', 'projects'] })}
                />
              )}
            </div>

            <div className="sticky bottom-0 z-10 mt-auto flex items-center justify-between gap-3 border-t border-border bg-card px-4 py-3 sm:px-6">
              {onDelete ? (
                <button
                  type="button"
                  onClick={onDelete}
                  data-testid="button-delete-site"
                  className="inline-flex items-center gap-1.5 rounded-md border border-input px-3 py-2 text-[12px] font-semibold text-foreground transition-colors hover:border-foreground/30 hover:bg-muted"
                >
                  <Trash2 className="h-3.5 w-3.5 text-destructive" aria-hidden="true" />
                  Delete site
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="rounded-md bg-[#07965B] px-4 py-2 text-[12px] font-bold text-white ring-1 ring-border transition-colors hover:bg-[#068A53]"
              >
                Close
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
