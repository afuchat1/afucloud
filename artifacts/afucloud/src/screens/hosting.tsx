import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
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
import { formatDate } from '@/lib/utils';
import { API_BASE } from '@/lib/api-base';
import { customFetchResponse } from '@workspace/api-client-react';
import { ExternalLink, Github, Globe, ListChecks, Plus, RefreshCw, Rocket, Monitor, Trash2 } from 'lucide-react';
import {
  HostingProjectPanel,
  type HostingDeployment as Deployment,
  type HostingProject,
} from '@/components/hosting-project-panel';
import { deploymentStatusLabel, isDeploymentActive, siteUrlFor, statusStyles } from '@/lib/hosting-client';
import { OrganizationBar } from '@/components/organization-bar';
import { getActiveOrganizationId, organizationHeaders, setActiveOrganizationId } from '@/lib/active-organization';
import {
  canManageOrganization,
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
};

type CloudflareAccount = { id: string; name: string };

const frameworkLabels: Record<string, string> = {
  static: 'Static site (no build)',
  vite: 'Vite',
  react: 'React',
  vue: 'Vue',
  angular: 'Angular',
  nextjs: 'Next.js (static export)',
};

const frameworkLabel = (value: string) => frameworkLabels[value] ?? value;

type BuildSettings = {
  framework: string;
  installCommand: string | null;
  buildCommand: string | null;
  outputDirectory: string | null;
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
  const [name, setName] = useState('');
  const [installationId, setInstallationId] = useState('');
  const [repositoryId, setRepositoryId] = useState('');
  const [branch, setBranch] = useState('');
  const [accountId, setAccountId] = useState('');
  const [rootDirectory, setRootDirectory] = useState('.');
  const [settingsRoot, setSettingsRoot] = useState('.');
  const [framework, setFramework] = useState('auto');
  const [installCommand, setInstallCommand] = useState('');
  const [buildCommand, setBuildCommand] = useState('');
  const [outputDirectory, setOutputDirectory] = useState('');
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [panelTab, setPanelTab] = useState('builds');
  const [deleteTarget, setDeleteTarget] = useState<HostingProject | null>(null);
  const [organizationId, setOrganizationId] = useState<string | null>(null);

  const organizationsQuery = useQuery({
    queryKey: ['organizations'],
    queryFn: () => organizationsFetch<Organization[]>('/v1/organizations'),
  });
  const organizations = organizationsQuery.data ?? [];
  const activeOrganization = organizations.find((organization) => organization.id === organizationId) ?? null;
  const canManage = canManageOrganization(activeOrganization?.role);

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
      (query.state.data ?? []).some((project) => isDeploymentActive(project.latestDeployment?.status)) ? 5000 : false,
  });

  const installations = installationsQuery.data?.installations ?? [];
  const activeInstallationId = installationId || installations[0]?.id || '';

  const repositoriesQuery = useQuery({
    queryKey: ['hosting', 'repositories', activeInstallationId],
    queryFn: () => jsonFetch<Repository[]>(`/v1/hosting/github/installations/${activeInstallationId}/repositories`),
    enabled: open && Boolean(activeInstallationId),
  });

  const accountsQuery = useQuery({
    queryKey: ['hosting', 'cloudflare-accounts'],
    queryFn: () => jsonFetch<CloudflareAccount[]>('/v1/hosting/cloudflare/accounts'),
    enabled: open,
  });

  const selectedRepository = (repositoriesQuery.data ?? []).find((repo) => repo.id === repositoryId) ?? null;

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

  const connectMutation = useMutation({
    mutationFn: () => jsonFetch<{ authorizationUrl: string }>('/v1/hosting/github/install', { method: 'POST' }),
    onSuccess: (data) => {
      window.location.assign(data.authorizationUrl);
    },
    onError: (error: Error) => {
      toast({ title: 'GitHub could not be connected', description: error.message, variant: 'destructive' });
    },
  });

  const cloudflareReconnectMutation = useMutation({
    mutationFn: () =>
      jsonFetch<{ authorizationUrl: string }>('/v1/cloudflare/connect', {
        method: 'POST',
        body: JSON.stringify({ returnPath: '/hosting', scope: 'organization' }),
      }),
    onSuccess: (data) => {
      window.location.assign(data.authorizationUrl);
    },
    onError: (error: Error) => {
      toast({ title: 'Cloudflare could not be connected', description: error.message, variant: 'destructive' });
    },
  });

  const createMutation = useMutation({
    mutationFn: () =>
      jsonFetch<HostingProject>('/v1/hosting/projects', {
        method: 'POST',
        body: JSON.stringify({
          name,
          installationId: activeInstallationId,
          repositoryId,
          repositoryFullName: selectedRepository?.fullName,
          providerAccountId: accountId,
          productionBranch: branch,
          rootDirectory,
          framework: framework || 'auto',
          runtime: 'static',
          installCommand: installCommand.trim() || null,
          buildCommand: buildCommand.trim() || null,
          outputDirectory: outputDirectory.trim() || null,
        }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'projects'] });
      toast({ title: 'Site created', description: 'The first deployment has been queued.' });
      setOpen(false);
      setName('');
      setRepositoryId('');
      setBranch('');
      setAccountId('');
      setRootDirectory('.');
      setSettingsRoot('.');
      setFramework('auto');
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

  useEffect(() => {
    const status = typeof router.query.cloudflare === 'string' ? router.query.cloudflare : null;
    if (!status) return;
    if (status === 'connected') {
      toast({
        title: 'Cloudflare reconnected',
        description: 'Pages access is now available. Pick an account to create your site.',
      });
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'cloudflare-accounts'] });
    } else {
      toast({
        title: 'Cloudflare connection failed',
        description: 'Start the connection again and approve the Pages permissions.',
        variant: 'destructive',
      });
    }
    void router.replace('/hosting', undefined, { shallow: true });
  }, [router, queryClient, toast]);

  const handleCreate = (event: React.FormEvent) => {
    event.preventDefault();
    createMutation.mutate();
  };

  const projects = projectsQuery.data ?? [];
  // Resolve the open site from the live list so its status keeps updating while
  // the panel is open instead of freezing at the moment it was opened.
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;
  const configured = installationsQuery.data?.configured !== false;
  const busyProjectId = deployMutation.isPending ? deployMutation.variables : undefined;

  return (
    <div className="space-y-6">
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

      <PageHeader
        title="Hosting"
        description="Deploy a GitHub repository and follow every build."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="gap-2"
              onClick={() => connectMutation.mutate()}
              disabled={connectMutation.isPending || !canManage}
              title={canManage ? undefined : 'Only organization owners and admins can connect GitHub'}
              data-testid="button-connect-github"
            >
              <Github className="h-4 w-4" />
              {installations.length > 0 ? 'Reconnect GitHub' : 'Connect GitHub'}
            </Button>
            <Button
              className="gap-2"
              onClick={() => setOpen(true)}
              disabled={installations.length === 0 || !canManage}
              title={canManage ? undefined : 'Only organization owners and admins can create sites'}
              data-testid="button-new-site"
            >
              <Plus className="h-4 w-4" />
              New site
            </Button>
          </div>
        }
      />

      {!configured && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
          GitHub hosting is not configured on the API. Add the GitHub App settings before connecting an account.
        </div>
      )}

      {installations.length > 0 && (
        <p className="text-sm text-muted-foreground">
          Connected to GitHub as{' '}
          <span className="font-medium text-foreground">
            {installations.map((item) => `@${item.accountLogin}`).join(', ')}
          </span>
        </p>
      )}

      {installationsQuery.isLoading || projectsQuery.isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {[...Array(3)].map((_, index) => (
            <div key={index} className="h-44 animate-pulse rounded-lg border border-card-border bg-card" />
          ))}
        </div>
      ) : installations.length === 0 ? (
        <EmptyState
          icon={Github}
          title="Connect GitHub to start deploying"
          description="Authorize the AfuCloud GitHub App, then pick a repository and branch to deploy."
          action={{ label: 'Connect GitHub', onClick: () => connectMutation.mutate() }}
        />
      ) : projects.length === 0 ? (
        <EmptyState
          icon={Rocket}
          title="No sites yet"
          description="Create your first site from a GitHub repository and AfuCloud builds it on every push."
          action={{ label: 'New site', onClick: () => setOpen(true) }}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {projects.map((project) => {
            const deployment = project.latestDeployment;
            const live = Boolean(
              deployment && (deployment.status === 'ready' || deployment.status === 'success'),
            );
            const openUrl = siteUrlFor(project.providerProjectName, live) ?? (live ? deployment?.deploymentUrl : null);
            return (
              <div key={project.id} className="rounded-lg border border-card-border bg-card p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                    <Rocket className="h-5 w-5 text-primary" strokeWidth={2} />
                  </div>
                  {deployment && (
                    <Badge className={statusStyles[deployment.status] ?? 'border-transparent bg-muted text-muted-foreground'}>
                      {deploymentStatusLabel(deployment.status)}
                    </Badge>
                  )}
                </div>

                <h3 className="mt-3 truncate font-semibold text-card-foreground">{project.name}</h3>
                <p className="truncate text-sm text-muted-foreground">{project.repositoryFullName}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Branch {project.productionBranch}
                  {deployment ? ` · ${formatDate(deployment.createdAt)}` : ''}
                </p>

                <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-border pt-3">
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    onClick={() => deployMutation.mutate(project.id)}
                    disabled={busyProjectId === project.id || !canManage}
                    data-testid={`button-deploy-${project.id}`}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {busyProjectId === project.id ? 'Queueing…' : 'Deploy'}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    onClick={() => {
                      setPanelTab('builds');
                      setActiveProjectId(project.id);
                    }}
                    data-testid={`button-builds-${project.id}`}
                  >
                    <ListChecks className="h-3.5 w-3.5" />
                    Builds
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    onClick={() => {
                      setPanelTab('preview');
                      setActiveProjectId(project.id);
                    }}
                    data-testid={`button-preview-${project.id}`}
                  >
                    <Monitor className="h-3.5 w-3.5" />
                    Preview
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="gap-1.5"
                    onClick={() => {
                      setPanelTab('domains');
                      setActiveProjectId(project.id);
                    }}
                    data-testid={`button-domains-${project.id}`}
                  >
                    <Globe className="h-3.5 w-3.5" />
                    Domains
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto gap-1.5 text-destructive hover:text-destructive"
                    onClick={() => setDeleteTarget(project)}
                    disabled={deleteMutation.isPending || !canManage}
                    data-testid={`button-delete-${project.id}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </Button>
                  {openUrl && (
                    <a
                      href={openUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    >
                      Open site
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <HostingProjectPanel
        project={activeProject}
        open={Boolean(activeProject)}
        initialTab={panelTab}
        onOpenChange={(next) => {
          if (!next) setActiveProjectId(null);
        }}
        onDeploy={(projectId) => deployMutation.mutate(projectId)}
        deploying={deployMutation.isPending}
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
            <div className="space-y-2">
              <Label htmlFor="site-name">Site name</Label>
              <Input
                id="site-name"
                placeholder="Marketing site"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                data-testid="input-site-name"
              />
            </div>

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
              <select
                id="site-repository"
                value={repositoryId}
                onChange={(event) => {
                  const repo = (repositoriesQuery.data ?? []).find((item) => item.id === event.target.value);
                  setRepositoryId(event.target.value);
                  setBranch(repo?.defaultBranch ?? '');
                  setSettingsRoot(rootDirectory.trim() || '.');
                }}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                required
                disabled={repositoriesQuery.isLoading || (repositoriesQuery.data ?? []).length === 0}
                data-testid="select-site-repository"
              >
                <option value="">
                  {repositoriesQuery.isLoading
                    ? 'Loading repositories…'
                    : (repositoriesQuery.data ?? []).length === 0
                      ? 'No repositories available'
                      : 'Select a repository'}
                </option>
                {(repositoriesQuery.data ?? []).map((repo) => (
                  <option key={repo.id} value={repo.id}>
                    {repo.fullName}
                  </option>
                ))}
              </select>
              {repositoriesQuery.error && (
                <p className="text-xs text-destructive">{(repositoriesQuery.error as Error).message}</p>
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
                {(branchesQuery.data ?? []).map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2" data-testid="build-settings">
              <div className="flex items-center justify-between gap-2">
                <Label>Build settings</Label>
                {selectedRepository && (
                  <span className="text-xs text-muted-foreground" data-testid="text-detected-framework">
                    {buildSettingsQuery.isLoading
                      ? 'Detecting…'
                      : buildSettingsQuery.data
                        ? `Detected: ${frameworkLabel(framework)}`
                        : 'Not detected'}
                  </span>
                )}
              </div>
              {!selectedRepository ? (
                <p className="text-xs text-muted-foreground">
                  Pick a repository and its build commands appear here.
                </p>
              ) : (
                <div className="space-y-3">
                  {buildSettingsQuery.data?.staticExportRequired && (
                    <p className="text-xs text-destructive">
                      This Next.js app has no static export configured, so AfuCloud cannot build it yet.
                    </p>
                  )}
                  <div className="space-y-1">
                    <Label htmlFor="site-install-command" className="text-xs text-muted-foreground">
                      Install command
                    </Label>
                    <Input
                      id="site-install-command"
                      value={installCommand}
                      onChange={(event) => setInstallCommand(event.target.value)}
                      placeholder="npm install"
                      data-testid="input-install-command"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="site-build-command" className="text-xs text-muted-foreground">
                      Build command
                    </Label>
                    <Input
                      id="site-build-command"
                      value={buildCommand}
                      onChange={(event) => setBuildCommand(event.target.value)}
                      placeholder="npm run build"
                      data-testid="input-build-command"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="site-output-directory" className="text-xs text-muted-foreground">
                      Output directory
                    </Label>
                    <Input
                      id="site-output-directory"
                      value={outputDirectory}
                      onChange={(event) => setOutputDirectory(event.target.value)}
                      placeholder="dist"
                      data-testid="input-output-directory"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Detected from the repository. Leave the commands empty to publish it as-is.
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="site-account">Deploy account</Label>
              <select
                id="site-account"
                value={accountId}
                onChange={(event) => setAccountId(event.target.value)}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                required
                disabled={accountsQuery.isLoading || (accountsQuery.data ?? []).length === 0}
                data-testid="select-site-account"
              >
                <option value="">
                  {accountsQuery.isLoading
                    ? 'Loading accounts…'
                    : (accountsQuery.data ?? []).length === 0
                      ? 'No account available'
                      : 'Select an account'}
                </option>
                {(accountsQuery.data ?? []).map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
              {accountsQuery.error && <p className="text-xs text-destructive">{(accountsQuery.error as Error).message}</p>}
              {!accountsQuery.isLoading && (accountsQuery.error || (accountsQuery.data ?? []).length === 0) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => cloudflareReconnectMutation.mutate()}
                  disabled={cloudflareReconnectMutation.isPending}
                  data-testid="button-reconnect-cloudflare"
                >
                  {cloudflareReconnectMutation.isPending ? 'Opening Cloudflare…' : 'Reconnect Cloudflare'}
                </Button>
              )}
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
