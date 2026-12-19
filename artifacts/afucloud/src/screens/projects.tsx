import { useState } from 'react';
import { Link } from '@/lib/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useListProjects, useCreateProject, getListProjectsQueryKey } from '@workspace/api-client-react';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { formatBytes, formatDate } from '@/lib/utils';
import { draftProject, type ProjectDraft } from '@/lib/ai-client';
import { Plus, FolderOpen, ArrowRight, Database, Calendar, Loader2, Sparkles } from 'lucide-react';

export default function ProjectsPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [idea, setIdea] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [draft, setDraft] = useState<ProjectDraft | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);

  // Turns a one-line idea into a filled-in project draft; the user can still
  // edit every field before creating the project.
  async function handleDraft() {
    if (idea.trim().length < 4 || drafting) return;
    setDrafting(true);
    setDraftError(null);
    try {
      const result = await draftProject(idea.trim());
      setDraft(result);
      setName(result.name);
      setDescription(result.description);
    } catch (error) {
      setDraftError((error as Error).message);
    } finally {
      setDrafting(false);
    }
  }

  const { data: projects, isLoading } = useListProjects();
  const createMutation = useCreateProject();

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    
    createMutation.mutate(
      { data: { name, description } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
          toast({
            title: 'Project created',
            description: `${name} has been created successfully`,
          });
          setOpen(false);
          setName('');
          setDescription('');
          setIdea('');
          setDraft(null);
        },
        onError: (error) => {
          toast({
            title: 'Failed to create project',
            description: error.message,
            variant: 'destructive',
          });
        },
      }
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Projects"
        description="Organize image libraries and project access."
        docsSection="images"
        actions={
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button className="gap-2" data-testid="button-create-project">
                <Plus className="h-4 w-4" />
                New Project
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Create New Project</DialogTitle>
              </DialogHeader>
              <form onSubmit={handleCreate} className="space-y-4">
                <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
                  <Label htmlFor="project-idea" className="flex items-center gap-1.5 text-xs font-medium">
                    <Sparkles className="h-3.5 w-3.5 text-primary" />
                    Start with an idea
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      id="project-idea"
                      placeholder="A recipe blog for busy parents"
                      value={idea}
                      onChange={(e) => setIdea(e.target.value)}
                      data-testid="input-project-idea"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={handleDraft}
                      disabled={drafting || idea.trim().length < 4}
                      className="gap-1.5"
                      data-testid="button-project-draft"
                    >
                      {drafting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                      {drafting ? 'Drafting…' : 'Draft'}
                    </Button>
                  </div>
                  {draftError && <p className="text-xs text-destructive">{draftError}</p>}
                  {draft && (
                    <div className="space-y-1.5" data-testid="project-draft">
                      {draft.tagline && <p className="text-xs text-muted-foreground">{draft.tagline}</p>}
                      {draft.features.length > 0 && (
                        <ul className="flex flex-wrap gap-1.5">
                          {draft.features.map((feature) => (
                            <li key={feature} className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary">
                              {feature}
                            </li>
                          ))}
                        </ul>
                      )}
                      {draft.stack.length > 0 && (
                        <p className="text-[11px] text-muted-foreground">Suggested stack: {draft.stack.join(' · ')}</p>
                      )}
                    </div>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="project-name">Project Name</Label>
                  <Input
                    id="project-name"
                    placeholder="My Project"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    data-testid="input-project-name"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="project-description">Description (optional)</Label>
                  <Textarea
                    id="project-description"
                    placeholder="A brief description of this project"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={3}
                    data-testid="input-project-description"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setOpen(false)}
                    data-testid="button-cancel"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={createMutation.isPending}
                    data-testid="button-submit"
                  >
                    {createMutation.isPending ? 'Creating...' : 'Create Project'}
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        }
      />

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-40 rounded-lg border border-card-border bg-card animate-pulse" />
          ))}
        </div>
      ) : projects && projects.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {projects.map((project, index) => (
            <Link
              key={project.id}
              href={`/projects/${project.id}`}
              className="group block"
              style={{ animationDelay: `${index * 30}ms` }}
            >
              <div className="rounded-lg border border-card-border bg-card p-5 transition-all hover:border-border hover:bg-accent/30">
                <div className="flex items-start justify-between gap-3 mb-4">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                    <FolderOpen className="h-5 w-5 text-primary" strokeWidth={2} />
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-1" />
                </div>
                
                <h3 className="font-semibold text-card-foreground mb-1 truncate">
                  {project.name}
                </h3>
                
                {project.description && (
                  <p className="text-sm text-muted-foreground line-clamp-2 mb-3">
                    {project.description}
                  </p>
                )}
                
                <div className="flex items-center gap-4 text-xs text-muted-foreground pt-3 border-t border-border">
                  <div className="flex items-center gap-1.5">
                    <Database className="h-3.5 w-3.5" />
                    <span>{project.imageCount || 0} images</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Calendar className="h-3.5 w-3.5" />
                    <span>{formatDate(project.createdAt)}</span>
                  </div>
                </div>
              </div>
            </Link>
          ))}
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
