import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import {
  deploymentStatusLabel,
  hostingFetch,
  isDeploymentActive,
  siteUrlFor,
  statusStyles,
} from '@/lib/hosting-client';
import { HostingBuildsTab } from '@/components/hosting-builds-tab';
import { HostingPreviewTab } from '@/components/hosting-preview-tab';
import { HostingDomainsTab } from '@/components/hosting-domains-tab';
import { Copy, ExternalLink, Globe, Trash2 } from 'lucide-react';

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
  previewDeploymentsEnabled?: boolean;
  latestDeployment: HostingDeployment | null;
};

type Props = {
  project: HostingProject | null;
  open: boolean;
  initialTab?: string;
  onOpenChange: (open: boolean) => void;
  onDeploy: (projectId: string) => void;
  deploying: boolean;
  onDelete?: () => void;
};

export function HostingProjectPanel({ project, open, initialTab, onOpenChange, onDeploy, deploying, onDelete }: Props) {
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
      (query.state.data ?? []).some((item) => isDeploymentActive(item.status)) ? 4000 : false,
  });

  const deployments = deploymentsQuery.data ?? [];
  const selected = deployments.find((item) => item.id === selectedId) ?? deployments[0] ?? null;
  const ready = deployments.find((item) => item.status === 'ready' || item.status === 'success') ?? null;
  const siteUrl = siteUrlFor(project?.providerProjectName, Boolean(ready));
  const openUrl = siteUrl ?? ready?.deploymentUrl ?? null;

  useEffect(() => {
    if (open) {
      setSelectedId(null);
      setTab(initialTab ?? 'builds');
      setAutoDeploy(project?.previewDeploymentsEnabled !== false);
    }
  }, [open, project?.id, project?.previewDeploymentsEnabled, initialTab]);

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: 'Copied', description: value });
    } catch {
      toast({ title: 'Copy failed', description: 'Select the URL and copy it manually.', variant: 'destructive' });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] w-full flex-col gap-4 overflow-hidden sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-6">
            <span className="truncate">{project?.name ?? 'Site'}</span>
            {project?.latestDeployment && (
              <Badge className={statusStyles[project.latestDeployment.status] ?? statusStyles.queued}>
                {deploymentStatusLabel(project.latestDeployment.status)}
              </Badge>
            )}
          </DialogTitle>
        </DialogHeader>

        {project && (
          <>
            <div className="space-y-2">
              <p className="truncate text-sm text-muted-foreground">
                {project.repositoryFullName} · branch {project.productionBranch}
              </p>
              <div className="flex flex-col gap-2 rounded-md border border-border bg-muted/30 p-2 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <Globe className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="truncate font-mono text-xs text-foreground" data-testid="site-url">
                    {openUrl ?? 'No live URL yet'}
                  </span>
                </div>
                {openUrl && (
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 gap-1.5"
                      onClick={() => copy(openUrl)}
                      data-testid="button-copy-site-url"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Copy
                    </Button>
                    <Button size="sm" variant="outline" className="h-8 gap-1.5" asChild>
                      <a href={openUrl} target="_blank" rel="noreferrer" data-testid="link-open-site">
                        Open site
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </Button>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between gap-3 rounded-md border border-border p-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">Auto-deploy</p>
                  <p className="text-xs text-muted-foreground">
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

            <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
              <TabsList className="w-full justify-start">
                <TabsTrigger value="builds" data-testid="tab-builds">
                  Builds
                </TabsTrigger>
                <TabsTrigger value="preview" data-testid="tab-preview">
                  Preview
                </TabsTrigger>
                <TabsTrigger value="domains" data-testid="tab-domains">
                  Domains
                </TabsTrigger>
              </TabsList>

              <div className="min-h-0 flex-1 overflow-y-auto pr-1">
                <TabsContent value="builds" className="m-0 pt-3">
                  <HostingBuildsTab
                    projectId={project.id}
                    deployments={deployments}
                    loading={deploymentsQuery.isLoading}
                    error={deploymentsQuery.error ? (deploymentsQuery.error as Error).message : null}
                    selected={selected}
                    onSelect={setSelectedId}
                    onDeploy={() => onDeploy(project.id)}
                    deploying={deploying}
                  />
                </TabsContent>

                <TabsContent value="preview" className="m-0 pt-3">
                  <HostingPreviewTab
                    siteUrl={siteUrl}
                    deploymentUrl={ready?.deploymentUrl ?? null}
                    status={selected?.status ?? null}
                    onDeploy={() => onDeploy(project.id)}
                    deploying={deploying}
                  />
                </TabsContent>

                <TabsContent value="domains" className="m-0 pt-3">
                  <HostingDomainsTab projectId={project.id} />
                </TabsContent>
              </div>
            </Tabs>

            {onDelete && (
              <div className="flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-muted-foreground">
                  Deleting removes this Pages project, its deployments, domains, and environment variables.
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  className="shrink-0 gap-1.5 self-start text-destructive hover:text-destructive sm:self-auto"
                  onClick={onDelete}
                  data-testid="button-delete-site"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete site
                </Button>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
