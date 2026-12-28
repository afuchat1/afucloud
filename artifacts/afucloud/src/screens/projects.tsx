import { useState } from 'react';
import { Link } from '@/lib/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  useListProjects,
  getListProjectsQueryKey,
  useGetBillingSummary,
  getGetBillingSummaryQueryKey,
  customFetchResponse,
  type Project,
} from '@workspace/api-client-react';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { CreateProjectDialog } from '@/components/create-project-dialog';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { formatDate } from '@/lib/utils';
import { Plus, FolderOpen, ArrowRight, Database, Calendar, Loader2, Pause, Play } from 'lucide-react';

const PAUSE_REASON_LABELS: Record<string, string> = {
  plan_expired: 'Paused — your paid plan ended',
  plan_limit: "Paused — over your plan's active projects",
  usage_limit: 'Paused — account storage is over its limit',
  manual: 'Paused by you',
};

function pauseLabel(reason?: string | null) {
  return PAUSE_REASON_LABELS[reason ?? ''] ?? 'Paused';
}

export default function ProjectsPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);

  const { data: projects, isLoading } = useListProjects();
  const { data: billing } = useGetBillingSummary();
  const [busyId, setBusyId] = useState<string | null>(null);

  // Pausing frees a slot, so resuming a project is a swap: the plan keeps its
  // number of active projects and the API refuses a resume that would exceed it.
  async function togglePause(project: { id: string; name: string }, pause: boolean) {
    setBusyId(project.id);
    try {
      const response = await customFetchResponse(
        `/api/v1/projects/${project.id}/${pause ? 'pause' : 'resume'}`,
        { method: 'POST' },
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
      await queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
      await queryClient.invalidateQueries({ queryKey: getGetBillingSummaryQueryKey() });
      toast({
        title: pause ? 'Project paused' : 'Project resumed',
        description: pause
          ? `${project.name} stops serving: its images and API requests are refused until you resume it.`
          : `${project.name} is serving its images and API requests again.`,
      });
    } catch (error) {
      toast({
        title: pause ? 'Could not pause project' : 'Could not resume project',
        description: (error as Error).message,
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  }

  const pausedProjects = ((projects ?? []) as Project[]).filter(project => project.pausedAt);
  const activeLimit = billing?.limits?.projects;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Projects"
        description="Organize image libraries and project access."
        actions={
          <>
            <Button
              className="gap-2"
              onClick={() => setOpen(true)}
              data-testid="button-create-project"
            >
              <Plus className="h-4 w-4" />
              New Project
            </Button>
            <CreateProjectDialog open={open} onOpenChange={setOpen} />
          </>
        }
      />

      {pausedProjects.length > 0 && (
        <div className="rounded-lg border border-border bg-muted/40 p-3 text-sm" data-testid="project-plan-notice">
          <p className="font-medium">
            {activeLimit
              ? `Your plan keeps ${activeLimit} projects active, so ${pausedProjects.length === 1 ? 'one project is' : `${pausedProjects.length} projects are`} paused.`
              : `${pausedProjects.length === 1 ? 'One project is' : `${pausedProjects.length} projects are`} paused.`}
          </p>
          <p className="text-muted-foreground">
            A paused project stops serving — its images and API requests are refused. To bring one back, pause another
            first, or subscribe to a plan with more active projects.
          </p>
          <Link
            href="/#pricing"
            className="mt-2 inline-flex items-center rounded-md border border-input px-2.5 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-muted"
          >
            View plans
          </Link>
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-40 rounded-lg border border-card-border bg-card animate-pulse" />
          ))}
        </div>
      ) : projects && projects.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {projects.map((project: Project, index: number) => {
            const paused = Boolean(project.pausedAt);
            return (
              <div
                key={project.id}
                className="rounded-lg border border-card-border bg-card transition-all hover:border-border hover:bg-accent/30"
                style={{ animationDelay: `${index * 30}ms` }}
                data-testid={`card-project-${project.slug}`}
              >
                <Link href={`/projects/detail?id=${project.id}`} className="group block p-5">
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                      <FolderOpen className="h-5 w-5 text-primary" strokeWidth={2} />
                    </div>
                    <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-1" />
                  </div>

                  <h3 className="font-semibold text-card-foreground mb-1 truncate">
                    {project.name}
                  </h3>

                  {paused && (
                    <span className="mb-2 inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                      <Pause className="h-3 w-3" />
                      {pauseLabel(project.pauseReason)}
                    </span>
                  )}

                  {project.description && (
                    <p className="text-sm text-muted-foreground line-clamp-2 mb-3">
                      {project.description}
                    </p>
                  )}
                </Link>

                <div className="flex items-center justify-between gap-3 border-t border-border px-5 py-3 text-xs text-muted-foreground">
                  <div className="flex items-center gap-4">
                    <div className="flex items-center gap-1.5">
                      <Database className="h-3.5 w-3.5" />
                      <span>{project.imageCount || 0} images</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Calendar className="h-3.5 w-3.5" />
                      <span>{formatDate(project.createdAt)}</span>
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 px-2 text-xs"
                    disabled={busyId === project.id}
                    onClick={() => togglePause(project, !paused)}
                    data-testid={`button-${paused ? 'resume' : 'pause'}-${project.slug}`}
                  >
                    {busyId === project.id
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      : paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                    {paused ? 'Resume' : 'Pause'}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <EmptyState
          icon={FolderOpen}
          title="No projects yet"
          description="Create your first project to start storing and managing digital assets"
          action={{
            label: 'Create Project',
            onClick: () => setOpen(true),
          }}
        />
      )}
    </div>
  );
}
