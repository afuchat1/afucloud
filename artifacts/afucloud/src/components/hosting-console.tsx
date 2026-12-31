import type { LucideIcon } from 'lucide-react';
import { ExternalLink, Globe, Monitor, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import { Link } from '@/lib/navigation';
import { cn, formatDateTime } from '@/lib/utils';
import { deploymentStatusLabel, isDeploymentActive, siteUrlFor } from '@/lib/hosting-client';
import type { HostingProject } from '@/components/hosting-project-panel';
import { FrameworkLogo, frameworkLabel } from '@/components/framework-logo';

export type ConsoleTab = 'overview' | 'deployments' | 'domains';

/** Status pill colours for the hosting console, in both themes. */
export function consoleStatusClass(status: string | null | undefined): string {
  if (status === 'ready' || status === 'success') return 'bg-primary/10 text-primary';
  if (status === 'failed' || status === 'failure') return 'bg-destructive/15 text-destructive';
  if (isDeploymentActive(status)) return 'bg-amber-500/15 text-amber-600 dark:text-amber-400';
  return 'bg-muted text-muted-foreground';
}

function StatusPill({ status }: { status: string | null | undefined }) {
  if (!status) return <span className="text-[11px] text-muted-foreground">—</span>;
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold', consoleStatusClass(status))}>
      <span className="h-1 w-1 rounded-full bg-current" aria-hidden="true" />
      {deploymentStatusLabel(status)}
    </span>
  );
}

export function liveUrlFor(project: HostingProject): string | null {
  const deployment = project.latestDeployment;
  const live = Boolean(deployment && (deployment.status === 'ready' || deployment.status === 'success'));
  return siteUrlFor(project.providerProjectName, live, project.platformHostname);
}

const rowActionClass =
  'inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40';

type RowHandlers = {
  canManage: boolean;
  busyProjectId?: string;
  pausingId?: string;
  deleting?: boolean;
  onDeploy: (projectId: string) => void;
  onOpen: (projectId: string, tab: string) => void;
  onTogglePause: (project: HostingProject, pause: boolean) => void;
  onDelete: (project: HostingProject) => void;
};

function RowActions({ project, canManage, busyProjectId, pausingId, deleting, onDeploy, onOpen, onTogglePause, onDelete }: RowHandlers & { project: HostingProject }) {
  const url = liveUrlFor(project);
  const paused = Boolean(project.pausedAt);
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => onOpen(project.id, 'builds')}
        data-testid={`button-builds-${project.id}`}
        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-foreground ring-1 ring-border transition-colors hover:bg-muted"
      >
        View
      </button>
      <button
        type="button"
        onClick={() => onDeploy(project.id)}
        disabled={busyProjectId === project.id || !canManage || paused}
        title={paused ? 'Resume the site to deploy' : 'Deploy now'}
        aria-label={`Deploy ${project.name}`}
        data-testid={`button-deploy-${project.id}`}
        className={rowActionClass}
      >
        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={() => onTogglePause(project, !paused)}
        disabled={pausingId === project.id || !canManage}
        title={paused ? 'Resume site' : 'Pause site'}
        aria-label={`${paused ? 'Resume' : 'Pause'} ${project.name}`}
        data-testid={`button-${paused ? 'resume' : 'pause'}-${project.id}`}
        className={rowActionClass}
      >
        {paused
          ? <Play className="h-3.5 w-3.5" aria-hidden="true" />
          : <Pause className="h-3.5 w-3.5" aria-hidden="true" />}
      </button>
      <button
        type="button"
        onClick={() => onOpen(project.id, 'preview')}
        title="Preview"
        aria-label={`Preview ${project.name}`}
        data-testid={`button-preview-${project.id}`}
        className={rowActionClass}
      >
        <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        onClick={() => onOpen(project.id, 'domains')}
        title="Domains"
        aria-label={`Domains for ${project.name}`}
        data-testid={`button-domains-${project.id}`}
        className={rowActionClass}
      >
        <Globe className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {url && (
        <a href={url} target="_blank" rel="noreferrer" title="Open site" aria-label={`Open ${project.name}`} className={rowActionClass}>
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      )}
      <button
        type="button"
        onClick={() => onDelete(project)}
        disabled={deleting || !canManage}
        title="Delete site"
        aria-label={`Delete ${project.name}`}
        data-testid={`button-delete-${project.id}`}
        className={cn(rowActionClass, 'hover:bg-destructive/15 hover:text-destructive')}
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export function HostingStats({ sites, live, building, failed }: { sites: number; live: number; building: number; failed: number }) {
  const stats = [
    { label: 'Sites', value: sites, tone: 'text-foreground' },
    { label: 'Live', value: live, tone: 'text-primary' },
    { label: 'Building', value: building, tone: 'text-amber-600 dark:text-amber-400' },
    { label: 'Failed', value: failed, tone: 'text-destructive' },
  ];
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {stats.map((stat) => (
        <div key={stat.label} className="rounded-lg bg-muted px-3 py-3 ring-1 ring-border">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{stat.label}</p>
          <p className={cn('mt-1.5 font-mono text-[30px] font-bold leading-none', stat.tone)}>{stat.value}</p>
        </div>
      ))}
    </div>
  );
}

const sitePauseLabels: Record<string, string> = {
  plan_expired: 'Paused — paid plan ended',
  plan_limit: "Paused — over the plan's active sites",
  usage_limit: 'Paused — storage over the plan limit',
  manual: 'Paused by you',
};

export function sitePauseLabel(reason: string | null | undefined): string {
  return sitePauseLabels[reason ?? ''] ?? 'Paused';
}

export function SiteRows({ projects, ...handlers }: RowHandlers & { projects: HostingProject[] }) {
  return (
    <div className="mt-3 overflow-hidden rounded-lg ring-1 ring-border">
      <div className="hidden gap-3 bg-muted/60 px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground lg:grid lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.3fr)_7rem_12rem_auto]">
        <span>Site</span>
        <span>Repository</span>
        <span>Status</span>
        <span>Updated</span>
        <span className="sr-only">Actions</span>
      </div>
      {projects.map((project) => {
        const deployment = project.latestDeployment;
        return (
          <div key={project.id} className="border-t border-border px-3 py-3 first:border-t-0">
            <div className="flex flex-col gap-2 lg:grid lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.3fr)_7rem_12rem_auto] lg:items-center lg:gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted p-1.5">
                  <FrameworkLogo framework={project.framework} className="h-full w-full" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-semibold text-foreground">{project.name}</p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {frameworkLabel(project.framework)} · {project.productionBranch}
                  </p>
                </div>
              </div>
              <p className="truncate text-[11px] text-muted-foreground">{project.repositoryFullName}</p>
              <div className="flex flex-wrap items-center gap-2">
                {project.pausedAt && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                    <Pause className="h-2.5 w-2.5" aria-hidden="true" />
                    {sitePauseLabel(project.pauseReason)}
                  </span>
                )}
                <StatusPill status={deployment?.status} />
              </div>
              <p className="font-mono text-[11px] text-muted-foreground">
                {deployment ? formatDateTime(deployment.createdAt) : '—'}
              </p>
              <div className="lg:justify-self-end">
                <RowActions project={project} {...handlers} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function DeploymentRows({ projects, ...handlers }: RowHandlers & { projects: HostingProject[] }) {
  const rows = [...projects]
    .filter((project) => project.latestDeployment)
    .sort((a, b) => new Date(b.latestDeployment!.createdAt).getTime() - new Date(a.latestDeployment!.createdAt).getTime());

  if (rows.length === 0) {
    return <p className="mt-3 rounded-lg bg-muted/60 px-3 py-6 text-center text-[13px] font-medium text-muted-foreground">No deployments yet. Deploy a site to start the first build.</p>;
  }

  return (
    <div className="mt-3 overflow-hidden rounded-lg ring-1 ring-border">
      <div className="hidden gap-3 bg-muted/60 px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground lg:grid lg:grid-cols-[minmax(0,1.4fr)_6.5rem_7.5rem_7rem_12rem_auto]">
        <span>Site</span>
        <span>Environment</span>
        <span>Branch</span>
        <span>Status</span>
        <span>Created</span>
        <span className="sr-only">Actions</span>
      </div>
      {rows.map((project) => {
        const deployment = project.latestDeployment!;
        return (
          <div key={project.id} className="border-t border-border px-3 py-3 first:border-t-0">
            <div className="flex flex-col gap-2 lg:grid lg:grid-cols-[minmax(0,1.4fr)_6.5rem_7.5rem_7rem_12rem_auto] lg:items-center lg:gap-3">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-semibold text-foreground">{project.name}</p>
                <p className="truncate text-[11px] text-muted-foreground">{deployment.commitMessage || project.repositoryFullName}</p>
              </div>
              <p className="text-[11px] text-muted-foreground">{deployment.environment}</p>
              <p className="truncate text-[11px] text-muted-foreground">{deployment.branch}</p>
              <StatusPill status={deployment.status} />
              <p className="font-mono text-[11px] text-muted-foreground">{formatDateTime(deployment.createdAt)}</p>
              <div className="lg:justify-self-end">
                <button
                  type="button"
                  onClick={() => handlers.onOpen(project.id, 'builds')}
                  data-testid={`deployment-view-${project.id}`}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-foreground ring-1 ring-border transition-colors hover:bg-muted"
                >
                  View
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function DomainRows({ projects }: { projects: HostingProject[] }) {
  if (projects.length === 0) {
    return <p className="mt-3 rounded-lg bg-muted/60 px-3 py-6 text-center text-[13px] font-medium text-muted-foreground">Create a site to publish it on an AfuCloud address.</p>;
  }

  return (
    <div className="mt-3 space-y-2">
      {projects.map((project) => {
        const url = liveUrlFor(project);
        return (
          <div key={project.id} className="flex flex-col gap-2 rounded-lg bg-muted/60 px-3 py-2.5 ring-1 ring-border sm:flex-row sm:items-center sm:gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-semibold text-foreground">{project.name}</p>
              <p className="truncate font-mono text-[11px] text-muted-foreground">{url ?? 'No live URL yet'}</p>
            </div>
            {url ? (
              <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline">
                Open site
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            ) : (
              <span className="text-[11px] text-muted-foreground">Waiting for the first successful build</span>
            )}
          </div>
        );
      })}
      <Link
        href="/domains"
        className="inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        Manage custom domains
        <ExternalLink className="h-3 w-3" aria-hidden="true" />
      </Link>
    </div>
  );
}

export function ConsoleEmpty({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  action: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Icon className="h-7 w-7" strokeWidth={1.6} aria-hidden="true" />
      </span>
      <h3 className="mt-4 text-[22px] font-bold leading-tight tracking-tight text-foreground">{title}</h3>
      <p className="mt-2 max-w-sm text-[13px] font-medium leading-relaxed text-muted-foreground">{description}</p>
      <button
        type="button"
        onClick={action.onClick}
        data-testid="button-empty-action"
        className="mt-5 inline-flex items-center gap-1.5 rounded-md bg-[#07965B] px-3.5 py-2 text-[13px] font-bold text-white transition-colors hover:bg-[#068A53]"
      >
        {action.label}
      </button>
    </div>
  );
}
