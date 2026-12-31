import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { API_BASE } from '@/lib/api-base';
import { LIVE_REFETCH_MS } from '@/lib/live-query';
import { customFetchResponse } from '@workspace/api-client-react';
import { Github, Plus, Rocket } from 'lucide-react';
import {
  HostingProjectPanel,
  type HostingDeployment as Deployment,
  type HostingProject,
} from '@/components/hosting-project-panel';
import { isDeploymentActive } from '@/lib/hosting-client';
import { OrganizationBar } from '@/components/organization-bar';
import { RepositoryPicker } from '@/components/repository-picker';
import {
  ConsoleEmpty,
  DeploymentRows,
  DomainRows,
  HostingStats,
  SiteRows,
  sitePauseLabel,
  type ConsoleTab,
} from '@/components/hosting-console';
import { getActiveOrganizationId, organizationHeaders, setActiveOrganizationId } from '@/lib/active-organization';
import {
  holdsPermission,
  organizationsFetch,
  type Organization,
} from '@/lib/organizations-client';

const authHeaders = () => ({
  'Content-Type': 'application/json',
  ...organizationHeaders(),
});

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await customFetchResponse(`${API_BASE}${path}`, {
    ...init,
    headers: { ...authHeaders(), ...(init?.headers ?? {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

type Installation = {
  id: string;
  installationId: string;
  accountLogin: string;
  accountType: string;
};

type InstallationsResponse = {
  configured: boolean;
  installations: Installation[];
};

type Repository = {
  id: string;
  fullName: string;
  name: string;
  private: boolean;
  defaultBranch: string;
  pushedAt?: string | null;
};

const consoleTabs: { key: ConsoleTab; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'deployments', label: 'Deployments' },
  { key: 'domains', label: 'Domains' },
];

const frameworkLabels: Record<string, string> = {
  static: 'Static site (no build)',
  vite: 'Vite',
  react: 'React',
  vue: 'Vue',
  angular: 'Angular',
  nextjs: 'Next.js (static export)',
  'tanstack-start': 'TanStack Start (Worker)',
};

const frameworkLabel = (value: string) => frameworkLabels[value] ?? value;

type BuildSettings = {
  framework: string;
  /** "worker" for a server-rendered app, which deploys as a Cloudflare Worker. */
  runtime?: string;
  installCommand: string | null;
  buildCommand: string | null;
  outputDirectory: string | null;
  /** The workspace folder a monorepo site builds from, or null at the root. */
  appDirectory: string | null;
  staticExportRequired: boolean;
};

const connectMessages: Record<string, { title: string; description: string; failed: boolean }> = {
  connected: { title: 'GitHub connected', description: 'Your repositories are now available for hosting.', failed: false },
  denied: { title: 'GitHub authorization cancelled', description: 'No changes were made.', failed: true },
  expired: { title: 'GitHub connection expired', description: 'Start the connection again from this page.', failed: true },
  'already-linked': { title: 'GitHub account already linked', description: 'This installation belongs to another AfuCloud account.', failed: true },
  'unauthorized-installation': { title: 'Installation not authorized', description: 'Grant the AfuCloud app access to this GitHub account and try again.', failed: true },
  failed: { title: 'GitHub connection failed', description: 'Try connecting again.', failed: true },
};

export default function HostingPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [open, setOpen] = useState(false);
  const [installationId, setInstallationId] = useState('');
  const [repositoryId, setRepositoryId] = useState('');
  const [branch, setBranch] = useState('');
  const [rootDirectory, setRootDirectory] = useState('.');
  const [settingsRoot, setSettingsRoot] = useState('.');
  const [framework, setFramework] = useState('auto');
  // Where the site runs: the AfuCloud edge for static and server-rendered sites,
  // or AfuCloud's own server for a Node.js or Python application.
  const [hostingTarget, setHostingTarget] = useState<'edge' | 'vps-node' | 'vps-python'>('edge');
  const [installCommand, setInstallCommand] = useState('');
  const [buildCommand, setBuildCommand] = useState('');
  const [outputDirectory, setOutputDirectory] = useState('');
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [panelTab, setPanelTab] = useState('builds');
  const [consoleTab, setConsoleTab] = useState<ConsoleTab>('overview');
  const [deleteTarget, setDeleteTarget] = useState<HostingProject | null>(null);
  const [organizationId, setOrganizationId] = useState<string | null>(null);

  const organizationsQuery = useQuery({
    queryKey: ['organizations'],
    queryFn: () => organizationsFetch<Organization[]>('/v1/organizations'),
  });
  const organizations = organizationsQuery.data ?? [];
  const activeOrganization = organizations.find((organization) => organization.id === organizationId) ?? null;
  const canManage = holdsPermission(activeOrganization?.role, activeOrganization?.permissions, 'hosting.projects');
  const canConnectGithub = holdsPermission(activeOrganization?.role, activeOrganization?.permissions, 'hosting.github');

  useEffect(() => {
    if (organizations.length === 0) return;
    const stored = getActiveOrganizationId();
    const next = organizations.find((organization) => organization.id === stored)?.id ?? organizations[0].id;
    if (next !== stored) {
      setActiveOrganizationId(next);
      void queryClient.invalidateQueries({ queryKey: ['hosting'] });
    }
    setOrganizationId((current) => (current && organizations.some((item) => item.id === current) ? current : next));
  }, [organizations, queryClient]);

  const installationsQuery = useQuery({
    queryKey: ['hosting', 'installations'],
    queryFn: () => jsonFetch<InstallationsResponse>('/v1/hosting/github/installations'),
  });

  const projectsQuery = useQuery({
    queryKey: ['hosting', 'projects'],
    queryFn: () => jsonFetch<HostingProject[]>('/v1/hosting/projects'),
    refetchInterval: (query) =>
      (query.state.data ?? []).some((project) => isDeploymentActive(project.latestDeployment?.status)) ? 5000 : LIVE_REFETCH_MS,
  });

  const installations = installationsQuery.data?.installations ?? [];
  const activeInstallationId = installationId || installations[0]?.id || '';

  const repositoriesQuery = useQuery({
    queryKey: ['hosting', 'repositories', activeInstallationId],
    queryFn: () => jsonFetch<Repository[]>(`/v1/hosting/github/installations/${activeInstallationId}/repositories`),
    enabled: open && Boolean(activeInstallationId),
  });

  const selectedRepository = (repositoriesQuery.data ?? []).find((repo) => repo.id === repositoryId) ?? null;
  // Sites are named after their repository, so creating one never asks for a name.
  const siteName = selectedRepository?.name ?? '';

  const branchesQuery = useQuery({
    queryKey: ['hosting', 'branches', activeInstallationId, selectedRepository?.fullName],
    queryFn: () =>
      jsonFetch<{ name: string }[]>(
        `/v1/hosting/github/installations/${activeInstallationId}/repositories/${selectedRepository!.fullName}/branches`,
      ),
    enabled: open && Boolean(activeInstallationId && selectedRepository),
  });

  // Detected build settings, requested as soon as a repository is picked so the
  // commands appear next to the branch instead of only after the site exists.
  const buildSettingsQuery = useQuery({
    queryKey: ['hosting', 'build-settings', activeInstallationId, selectedRepository?.fullName, settingsRoot],
    queryFn: () =>
      jsonFetch<BuildSettings>(
        `/v1/hosting/github/installations/${activeInstallationId}/repositories/${selectedRepository!.fullName}/build-settings?rootDirectory=${encodeURIComponent(settingsRoot || '.')}`,
      ),
    enabled: open && Boolean(activeInstallationId && selectedRepository),
  });

  useEffect(() => {
    const settings = buildSettingsQuery.data;
    if (!settings) return;
    setFramework(settings.framework);
    setInstallCommand(settings.installCommand ?? '');
    setBuildCommand(settings.buildCommand ?? '');
    setOutputDirectory(settings.outputDirectory ?? '');
  }, [buildSettingsQuery.data]);

  // GitHub can refuse the branch listing (missing Contents permission on the App).
  // Keep the repository's default branch selectable so site creation is not blocked.
  const branchOptions = (branchesQuery.data ?? []).map((item) => item.name);
  if (branchOptions.length === 0 && selectedRepository) {
    branchOptions.push(selectedRepository.defaultBranch);
  }

  const connectMutation = useMutation({
    mutationFn: () => jsonFetch<{ authorizationUrl: string }>('/v1/hosting/github/install', { method: 'POST' }),
    onSuccess: (data) => {
      window.location.assign(data.authorizationUrl);
    },
    onError: (error: Error) => {
      toast({ title: 'GitHub could not be connected', description: error.message, variant: 'destructive' });
    },
  });

  const createMutation = useMutation({
    mutationFn: () =>
      jsonFetch<HostingProject>('/v1/hosting/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: siteName,
          installationId: activeInstallationId,
          repositoryId,
          repositoryFullName: selectedRepository?.fullName,
          productionBranch: branch,
          rootDirectory,
          framework: framework || 'auto',
          runtime: hostingTarget === 'vps-python' ? 'python' : hostingTarget === 'vps-node' ? 'node' : 'static',
          ...(hostingTarget === 'edge' ? {} : { provider: 'vps' }),
          ...(installCommand.trim() ? { installCommand: installCommand.trim() } : {}),
          ...(buildCommand.trim() ? { buildCommand: buildCommand.trim() } : {}),
          ...(outputDirectory.trim() ? { outputDirectory: outputDirectory.trim() } : {}),
        }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'projects'] });
      toast({ title: 'Site created', description: 'The first deployment has been queued.' });
      setOpen(false);
      setRepositoryId('');
      setBranch('');
      setRootDirectory('.');
      setSettingsRoot('.');
      setFramework('auto');
      setHostingTarget('edge');
      setInstallCommand('');
      setBuildCommand('');
      setOutputDirectory('');
    },
    onError: (error: Error) => {
      toast({ title: 'Could not create the site', description: error.message, variant: 'destructive' });
    },
  });

  const deployMutation = useMutation({
    mutationFn: (projectId: string) =>
      jsonFetch<Deployment>(`/v1/hosting/projects/${projectId}/deployments`, { method: 'POST', body: '{}' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'projects'] });
      toast({ title: 'Deployment queued', description: 'The build will start shortly.' });
    },
    onError: (error: Error) => {
      toast({ title: 'Could not queue the deployment', description: error.message, variant: 'destructive' });
    },
  });

  const pauseMutation = useMutation({
    mutationFn: ({ projectId, pause }: { projectId: string; pause: boolean }) =>
      jsonFetch<HostingProject>(`/v1/hosting/projects/${projectId}/${pause ? 'pause' : 'resume'}`, {
        method: 'POST',
        body: '{}',
      }),
    onSuccess: (_site, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'projects'] });
      toast({
        title: variables.pause ? 'Site paused' : 'Site resumed',
        description: variables.pause
          ? 'The site stops serving: its address answers with a paused page until you resume it.'
          : 'The site is serving again.',
      });
    },
    onError: (error: Error) => {
      // A resume that could not put the site back leaves the row unpaused and
      // AfuCloud retrying, so the list is refreshed to show what actually
      // happened instead of the stale paused state.
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'projects'] });
      toast({ title: 'Could not change the site', description: error.message, variant: 'destructive' });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (projectId: string) =>
      jsonFetch<{ message: string }>(`/v1/hosting/projects/${projectId}`, { method: 'DELETE' }),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'projects'] });
      toast({ title: 'Site deleted', description: data.message ?? 'The site and its history were removed.' });
      setActiveProjectId(null);
      setDeleteTarget(null);
    },
    onError: (error: Error) => {
      toast({ title: 'Could not delete the site', description: error.message, variant: 'destructive' });
    },
  });

  // A paused site's page sends its owner here after signing in, naming the site
  // to open, so they land on the hosting panel they have to restore.
  useEffect(() => {
    const requested = typeof router.query.project === 'string' ? router.query.project : null;
    if (!requested) return;
    setActiveProjectId(requested);
    void router.replace('/hosting', undefined, { shallow: true });
  }, [router]);

  useEffect(() => {
    const status = typeof router.query.github === 'string' ? router.query.github : null;
    if (!status) return;
    const message = connectMessages[status] ?? connectMessages.failed;
    toast({
      title: message.title,
      description: message.description,
      ...(message.failed ? { variant: 'destructive' as const } : {}),
    });
    void router.replace('/hosting', undefined, { shallow: true });
    void queryClient.invalidateQueries({ queryKey: ['hosting'] });
  }, [router, queryClient, toast]);

  const handleCreate = (event: React.FormEvent) => {
    event.preventDefault();
    // The repository is chosen through the custom picker, so it no longer has
    // native form validation to block an empty submit.
    if (!repositoryId) return;
    createMutation.mutate();
  };

  const projects = projectsQuery.data ?? [];
  // Resolve the open site from the live list so its status keeps updating while
  // the panel is open instead of freezing at the moment it was opened.
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;
  const configured = installationsQuery.data?.configured !== false;
  const busyProjectId = deployMutation.isPending ? deployMutation.variables : undefined;
  const pausingId = pauseMutation.isPending ? pauseMutation.variables?.projectId : undefined;
  const pausedSites = projects.filter((project) => project.pausedAt);

  const liveCount = projects.filter(
    (project) =>
      project.latestDeployment &&
      (project.latestDeployment.status === 'ready' || project.latestDeployment.status === 'success'),
  ).length;
  const buildingCount = projects.filter((project) => isDeploymentActive(project.latestDeployment?.status)).length;
  const failedCount = projects.filter(
    (project) =>
      project.latestDeployment &&
      (project.latestDeployment.status === 'failed' || project.latestDeployment.status === 'failure'),
  ).length;

  const openPanel = (projectId: string, tab: string) => {
    setPanelTab(tab);
    setActiveProjectId(projectId);
  };

  return (
    <div className="space-y-4">
      {organizations.length > 0 && (
        <OrganizationBar
          organizations={organizations}
          activeId={organizationId}
          onSelect={(next) => {
            setActiveOrganizationId(next);
            setOrganizationId(next);
            setActiveProjectId(null);
            void queryClient.invalidateQueries({ queryKey: ['hosting'] });
          }}
          onChanged={() => {
            void queryClient.invalidateQueries({ queryKey: ['hosting'] });
          }}
        />
      )}

      <section className="overflow-hidden rounded-xl bg-card text-foreground shadow-lg ring-1 ring-border">
        <div className="flex items-center gap-1.5 border-b border-border px-4 py-2.5 text-[11px] font-medium text-muted-foreground">
          <span>All projects</span>
          <span aria-hidden="true">/</span>
          <span>Projects</span>
          <span aria-hidden="true">/</span>
          <span className="font-semibold text-foreground">Hosting</span>
          <span className="ml-auto inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-[#0EA85F]" aria-hidden="true" />
            {projects.length === 0 ? 'No sites yet' : `${projects.length} ${projects.length === 1 ? 'site' : 'sites'}`}
          </span>
        </div>

        <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-[28px] font-bold leading-tight tracking-tight text-foreground">Hosting</h1>
            <p className="mt-1.5 text-[13px] font-medium leading-relaxed text-muted-foreground">
              {installations.length > 0 ? (
                <>
                  Connected to GitHub as{' '}
                  <span className="font-semibold text-primary">{installations.map((item) => `@${item.accountLogin}`).join(', ')}</span>
                </>
              ) : (
                'Deploy a GitHub repository and follow every build.'
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => connectMutation.mutate()}
              disabled={connectMutation.isPending || !canConnectGithub}
              title={canConnectGithub ? undefined : 'Your organization has not given you permission to connect GitHub'}
              data-testid="button-connect-github"
              className="inline-flex items-center gap-1.5 rounded-md border border-input px-2.5 py-1.5 text-[13px] font-semibold text-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              <Github className="h-3.5 w-3.5" aria-hidden="true" />
              {installations.length > 0 ? 'Reconnect GitHub' : 'Connect GitHub'}
            </button>
            <button
              type="button"
              onClick={() => setOpen(true)}
              disabled={installations.length === 0 || !canManage}
              title={canManage ? undefined : 'Your organization has not given you permission to create sites'}
              data-testid="button-new-site"
              className="inline-flex items-center gap-1.5 rounded-md bg-[#07965B] px-3 py-1.5 text-[13px] font-bold text-white transition-colors hover:bg-[#068A53] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              New site
            </button>
          </div>
        </div>

        <div className="flex items-center gap-4 border-b border-border px-4" role="tablist" aria-label="Hosting views">
          {consoleTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={consoleTab === tab.key}
              onClick={() => setConsoleTab(tab.key)}
              className={cn(
                '-mb-px border-b-2 py-2.5 text-[14px] font-semibold transition-colors',
                consoleTab === tab.key
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="px-4 py-4">
          {!configured && (
            <div className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
              GitHub hosting is not configured on the API. Add the GitHub App settings before connecting an account.
            </div>
          )}

          {installationsQuery.isLoading || projectsQuery.isLoading ? (
            <div className="space-y-2">
              {[...Array(3)].map((_, index) => (
                <div key={index} className="h-14 animate-pulse rounded-md bg-muted" />
              ))}
            </div>
          ) : installations.length === 0 ? (
            <ConsoleEmpty
              icon={Github}
              title="Connect GitHub to start deploying"
              description="Authorize the AfuCloud GitHub App, then pick a repository and branch to deploy."
              action={{ label: 'Connect GitHub', onClick: () => connectMutation.mutate() }}
            />
          ) : projects.length === 0 ? (
            <ConsoleEmpty
              icon={Rocket}
              title="No sites yet"
              description="Create your first site from a GitHub repository and AfuCloud builds it on every push."
              action={{ label: 'New site', onClick: () => setOpen(true) }}
            />
          ) : (
            <>
              {pausedSites.length > 0 && (
                <div
                  role="status"
                  data-testid="banner-sites-paused"
                  className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5"
                >
                  <p className="text-[13px] font-semibold text-foreground">
                    {pausedSites.length === 1 ? 'One site is paused' : `${pausedSites.length} sites are paused`}
                  </p>
                  <ul className="mt-1 space-y-0.5 text-[12px] leading-relaxed text-muted-foreground">
                    {pausedSites.map((site) => (
                      <li key={site.id}>
                        {site.name} — {sitePauseLabel(site.pauseReason)}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">
                    Your hosting plan keeps a limited number of sites active. A paused site stops serving — its
                    address answers with a paused page until you resume it. Pause another site to swap the active
                    slot, or upgrade your hosting plan, paid by card.
                  </p>
                  <a
                    href="/#pricing"
                    className="mt-2 inline-flex items-center rounded-md border border-input px-2.5 py-1.5 text-[12px] font-semibold text-foreground transition-colors hover:bg-muted"
                  >
                    View plans
                  </a>
                </div>
              )}
              <HostingStats sites={projects.length} live={liveCount} building={buildingCount} failed={failedCount} />
              {consoleTab === 'overview' && (
                <SiteRows
                  projects={projects}
                  canManage={canManage}
                  busyProjectId={busyProjectId}
                  pausingId={pausingId}
                  deleting={deleteMutation.isPending}
                  onDeploy={(projectId) => deployMutation.mutate(projectId)}
                  onOpen={openPanel}
                  onTogglePause={(project, pause) => pauseMutation.mutate({ projectId: project.id, pause })}
                  onDelete={(project) => setDeleteTarget(project)}
                />
              )}
              {consoleTab === 'deployments' && (
                <DeploymentRows
                  projects={projects}
                  canManage={canManage}
                  busyProjectId={busyProjectId}
                  pausingId={pausingId}
                  deleting={deleteMutation.isPending}
                  onDeploy={(projectId) => deployMutation.mutate(projectId)}
                  onOpen={openPanel}
                  onTogglePause={(project, pause) => pauseMutation.mutate({ projectId: project.id, pause })}
                  onDelete={(project) => setDeleteTarget(project)}
                />
              )}
              {consoleTab === 'domains' && <DomainRows projects={projects} />}
            </>
          )}
        </div>
      </section>

      <HostingProjectPanel
        project={activeProject}
        open={Boolean(activeProject)}
        initialTab={panelTab}
        onOpenChange={(next) => {
          if (!next) setActiveProjectId(null);
        }}
        onDeploy={(projectId) => deployMutation.mutate(projectId)}
        deploying={deployMutation.isPending}
        onResume={(projectId) => pauseMutation.mutate({ projectId, pause: false })}
        resuming={pauseMutation.isPending}
        onDelete={() => {
          if (activeProject) setDeleteTarget(activeProject);
        }}
      />

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New site</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-4">
            {installations.length > 1 && (
              <div className="space-y-2">
                <Label htmlFor="site-installation">GitHub account</Label>
                <select
                  id="site-installation"
                  value={activeInstallationId}
                  onChange={(event) => {
                    setInstallationId(event.target.value);
                    setRepositoryId('');
                    setBranch('');
                  }}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                >
                  {installations.map((item) => (
                    <option key={item.id} value={item.id}>
                      @{item.accountLogin}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="site-repository">Repository</Label>
              <RepositoryPicker
                repositories={repositoriesQuery.data ?? []}
                value={repositoryId}
                loading={repositoriesQuery.isLoading}
                disabled={(repositoriesQuery.data ?? []).length === 0}
                onChange={(repo) => {
                  setRepositoryId(repo.id);
                  setBranch(repo.defaultBranch ?? '');
                  setSettingsRoot(rootDirectory.trim() || '.');
                }}
              />
              {repositoriesQuery.error && (
                <p className="text-xs text-destructive">{(repositoriesQuery.error as Error).message}</p>
              )}
              {siteName && (
                <p className="text-xs text-muted-foreground" data-testid="text-site-name">
                  The site will be named “{siteName}”.
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="site-branch">Production branch</Label>
              <select
                id="site-branch"
                value={branch}
                onChange={(event) => setBranch(event.target.value)}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                required
                disabled={!selectedRepository || branchesQuery.isLoading}
                data-testid="select-site-branch"
              >
                <option value="">{branchesQuery.isLoading ? 'Loading branches…' : 'Select a branch'}</option>
                {branchOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              {branchesQuery.error && (
                <p className="text-xs text-destructive">{(branchesQuery.error as Error).message}</p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="site-target">Where it runs</Label>
              <select
                id="site-target"
                value={hostingTarget}
                onChange={(event) =>
                  setHostingTarget(event.target.value as 'edge' | 'vps-node' | 'vps-python')
                }
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                data-testid="select-site-target"
              >
                <option value="edge">AfuCloud edge — static and server-rendered sites</option>
                <option value="vps-node">AfuCloud server — Node.js application</option>
                <option value="vps-python">AfuCloud server — Python application</option>
              </select>
              <p className="text-xs text-muted-foreground">
                {hostingTarget === 'edge'
                  ? 'Static sites and server-rendered apps are served from AfuCloud’s edge.'
                  : 'Your app runs in its own container on AfuCloud’s server with the site’s environment variables. A Dockerfile in the repository is used as-is and decides the port; otherwise the app starts from its own start script or Procfile.'}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="site-root">Root directory</Label>
              <Input
                id="site-root"
                value={rootDirectory}
                onChange={(event) => setRootDirectory(event.target.value)}
                onBlur={() => setSettingsRoot(rootDirectory.trim() || '.')}
                placeholder="."
                data-testid="input-site-root"
              />
              <p className="text-xs text-muted-foreground">Use . for the repository root.</p>
            </div>

            <div className="space-y-3 rounded-md border border-input px-3 py-3" data-testid="site-build-settings">
              <div>
                <p className="text-sm font-medium">Build settings</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Leave these empty to detect them from the repository. Set them when detection picks the
                  wrong app in a monorepo — for example a workspace at artifacts/my-app.
                </p>
              </div>
              {selectedRepository && (
                <p className="text-xs text-muted-foreground" data-testid="text-detected-framework">
                  {buildSettingsQuery.isLoading
                    ? 'Detecting…'
                    : buildSettingsQuery.data
                      ? `Detected: ${frameworkLabel(framework)}`
                      : 'Not detected'}
                </p>
              )}
              {buildSettingsQuery.data?.appDirectory && (
                <p className="text-[11px] text-muted-foreground" data-testid="text-app-directory">
                  Building the workspace app in {buildSettingsQuery.data.appDirectory}.
                </p>
              )}
              {buildSettingsQuery.data?.runtime === 'worker' && (
                <p className="text-[11px] text-muted-foreground" data-testid="text-site-runtime">
                  This app renders on the server, so AfuCloud deploys it as a server-rendered site.
                </p>
              )}
              {buildSettingsQuery.data?.staticExportRequired && (
                <p className="text-xs text-destructive">
                  This Next.js app has no static export configured, so AfuCloud cannot build it yet.
                </p>
              )}
              <div className="space-y-2">
                <Label htmlFor="site-install-command">Install command</Label>
                <Input
                  id="site-install-command"
                  value={installCommand}
                  onChange={(event) => setInstallCommand(event.target.value)}
                  placeholder="Auto — e.g. pnpm install"
                  data-testid="input-site-install-command"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="site-build-command">Build command</Label>
                <Input
                  id="site-build-command"
                  value={buildCommand}
                  onChange={(event) => setBuildCommand(event.target.value)}
                  placeholder="Auto — e.g. pnpm --filter @workspace/app run build"
                  data-testid="input-site-build-command"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="site-output-directory">Output directory</Label>
                <Input
                  id="site-output-directory"
                  value={outputDirectory}
                  onChange={(event) => setOutputDirectory(event.target.value)}
                  placeholder="Auto — e.g. artifacts/ajs-remote-job/dist"
                  data-testid="input-site-output-directory"
                />
                <p className="text-xs text-muted-foreground">
                  Folder published after the build, relative to the root directory.
                </p>
              </div>
            </div>

            {createMutation.error && (
              <p className="text-sm text-destructive">{(createMutation.error as Error).message}</p>
            )}

            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={createMutation.isPending} data-testid="button-create-site">
                {createMutation.isPending ? 'Creating…' : 'Create site'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(next) => {
          if (!next && !deleteMutation.isPending) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent data-testid="delete-site-confirmation">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes the AfuCloud site, every deployment and build log, custom
              domains, and environment variables. The site URL stops working immediately and this cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="rounded-md bg-muted p-3">
            <p className="text-xs text-muted-foreground">Repository</p>
            <code className="mt-1 block break-all text-xs">{deleteTarget?.repositoryFullName}</code>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="cancel-delete-site" disabled={deleteMutation.isPending}>
              Keep site
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                if (deleteTarget) deleteMutation.mutate(deleteTarget.id);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deleteMutation.isPending}
              data-testid="confirm-delete-site"
            >
              {deleteMutation.isPending ? 'Deleting…' : 'Delete site'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
