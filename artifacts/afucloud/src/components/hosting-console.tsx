import type { LucideIcon } from 'lucide-react';
import { ExternalLink, Eye, Globe, Monitor, RefreshCw, Trash2 } from 'lucide-react';
import { Link } from '@/lib/navigation';
import { cn, formatDateTime } from '@/lib/utils';
import { deploymentStatusLabel, isDeploymentActive, siteUrlFor } from '@/lib/hosting-client';
import type { HostingProject } from '@/components/hosting-project-panel';

export type ConsoleTab = 'overview' | 'deployments' | 'domains';

/** Status pill colours for the dark hosting console. */
export function consoleStatusClass(status: string | null | undefined): string {
  if (status === 'ready' || status === 'success') return 'bg-[#0EA85F]/15 text-[#3FDB9C]';
  if (status === 'failed' || status === 'failure') return 'bg-[#FF3B30]/15 text-[#FF8A82]';
  if (isDeploymentActive(status)) return 'bg-[#F59E0B]/15 text-[#F0B34B]';
  return 'bg-white/10 text-white/80';
}

function StatusPill({ status }: { status: string | null | undefined }) {
  if (!status) return <span className="text-[11px] text-white/70">—</span>;
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-[2px] text-[10px] font-semibold', consoleStatusClass(status))}>
      <span className="h-1 w-1 rounded-full bg-current" aria-hidden="true" />
      {deploymentStatusLabel(status)}
    </span>
  );
}

export function liveUrlFor(project: HostingProject): string | null {
  const deployment = project.latestDeployment;
  const live = Boolean(deployment && (deployment.status === 'ready' || deployment.status === 'success'));
  return siteUrlFor(project.providerProjectName, live) ?? (live ? deployment?.deploymentUrl ?? null : null);
}

const rowActionClass =
  'inline-flex h-7 w-7 items-center justify-center rounded-md text-white/85 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40';

type RowHandlers = {
  canManage: boolean;
  busyProjectId?: string;
  deleting?: boolean;
  onDeploy: (projectId: string) => void;
  onOpen: (projectId: string, tab: string) => void;
  onDelete: (project: HostingProject) => void;
};

function RowActions({ project, canManage, busyProjectId, deleting, onDeploy, onOpen, onDelete }: RowHandlers & { project: HostingProject }) {
  const url = liveUrlFor(project);
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => onOpen(project.id, 'builds')}
        data-testid={`button-builds-${project.id}`}
        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-white ring-1 ring-white/25 transition-colors hover:bg-white/10"
      >
        View
      </button>
      <button
        type="button"
        onClick={() => onDeploy(project.id)}
        disabled={busyProjectId === project.id || !canManage}
        title="Deploy now"
        aria-label={`Deploy ${project.name}`}
        data-testid={`button-deploy-${project.id}`}
        className={rowActionClass}
      >
        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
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
        className={cn(rowActionClass, 'hover:bg-[#FF3B30]/15 hover:text-[#FF8A82]')}
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export function HostingStats({ sites, live, building, failed }: { sites: number; live: number; building: number; failed: number }) {
  const stats = [
    { label: 'Sites', value: sites, tone: 'text-white' },
    { label: 'Live', value: live, tone: 'text-[#3FDB9C]' },
    { label: 'Building', value: building, tone: 'text-[#F0B34B]' },
    { label: 'Failed', value: failed, tone: 'text-[#FF8A82]' },
  ];
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {stats.map((stat) => (
        <div key={stat.label} className="rounded-md bg-white/[0.07] px-3 py-3 ring-1 ring-white/10">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-white/80">{stat.label}</p>
          <p className={cn('mt-1.5 font-mono text-[30px] font-bold leading-none', stat.tone)}>{stat.value}</p>
        </div>
      ))}
    </div>
  );
}

export function SiteRows({ projects, ...handlers }: RowHandlers & { projects: HostingProject[] }) {
  return (
    <div className="mt-3 overflow-hidden rounded-lg ring-1 ring-white/5">
      <div className="hidden gap-3 bg-white/[0.03] px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/80 lg:grid lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.3fr)_7rem_12rem_auto]">
        <span>Site</span>
        <span>Repository</span>
        <span>Status</span>
        <span>Updated</span>
        <span className="sr-only">Actions</span>
      </div>
      {projects.map((project) => {
        const deployment = project.latestDeployment;
        return (
          <div key={project.id} className="border-t border-white/5 px-3 py-3 first:border-t-0">
            <div className="flex flex-col gap-2 lg:grid lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.3fr)_7rem_12rem_auto] lg:items-center lg:gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white/[0.06] text-[#3FDB9C]">
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-semibold text-white">{project.name}</p>
                  <p className="truncate text-[11px] text-white/80">Branch {project.productionBranch}</p>
                </div>
              </div>
              <p className="truncate text-[11px] text-white/85">{project.repositoryFullName}</p>
              <div className="flex items-center gap-2">
                <StatusPill status={deployment?.status} />
              </div>
              <p className="font-mono text-[11px] text-white/80">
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
    return <p className="mt-3 rounded-lg bg-white/[0.03] px-3 py-6 text-center text-[13px] font-medium text-white/85">No deployments yet. Deploy a site to start the first build.</p>;
  }

  return (
    <div className="mt-3 overflow-hidden rounded-lg ring-1 ring-white/5">
      <div className="hidden gap-3 bg-white/[0.03] px-3 py-2.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/80 lg:grid lg:grid-cols-[minmax(0,1.4fr)_6.5rem_7.5rem_7rem_12rem_auto]">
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
          <div key={project.id} className="border-t border-white/5 px-3 py-3 first:border-t-0">
            <div className="flex flex-col gap-2 lg:grid lg:grid-cols-[minmax(0,1.4fr)_6.5rem_7.5rem_7rem_12rem_auto] lg:items-center lg:gap-3">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-semibold text-white">{project.name}</p>
                <p className="truncate text-[11px] text-white/80">{deployment.commitMessage || project.repositoryFullName}</p>
              </div>
              <p className="text-[11px] text-white/85">{deployment.environment}</p>
              <p className="truncate text-[11px] text-white/85">{deployment.branch}</p>
              <StatusPill status={deployment.status} />
              <p className="font-mono text-[11px] text-white/80">{formatDateTime(deployment.createdAt)}</p>
              <div className="lg:justify-self-end">
                <button
                  type="button"
                  onClick={() => handlers.onOpen(project.id, 'builds')}
                  data-testid={`deployment-view-${project.id}`}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-white ring-1 ring-white/25 transition-colors hover:bg-white/10"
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
    return <p className="mt-3 rounded-lg bg-white/[0.03] px-3 py-6 text-center text-[13px] font-medium text-white/85">Create a site to publish it on an AfuCloud address.</p>;
  }

  return (
    <div className="mt-3 space-y-2">
      {projects.map((project) => {
        const url = liveUrlFor(project);
        return (
          <div key={project.id} className="flex flex-col gap-2 rounded-lg bg-white/[0.03] px-3 py-2.5 ring-1 ring-white/5 sm:flex-row sm:items-center sm:gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-semibold text-white">{project.name}</p>
              <p className="truncate font-mono text-[11px] text-white/85">{url ?? 'No live URL yet'}</p>
            </div>
            {url ? (
              <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] font-medium text-[#3FDB9C] hover:underline">
                Open site
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            ) : (
              <span className="text-[11px] text-white/80">Waiting for the first successful build</span>
            )}
          </div>
        );
      })}
      <Link
        href="/domains"
        className="inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-[11px] font-medium text-white/80 transition-colors hover:text-white"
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
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/[0.06] text-white/80">
        <Icon className="h-7 w-7" strokeWidth={1.6} aria-hidden="true" />
      </span>
      <h3 className="mt-4 text-[22px] font-bold leading-tight tracking-tight text-white">{title}</h3>
      <p className="mt-2 max-w-sm text-[13px] font-medium leading-relaxed text-white/85">{description}</p>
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
