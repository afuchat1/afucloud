import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  useCreateProject,
  getListProjectsQueryKey,
  getGetAnalyticsOverviewQueryKey,
} from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { draftProject, type ProjectDraft } from '@/lib/ai-client';
import { Loader2, Sparkles } from 'lucide-react';

interface CreateProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * The one place a project is created, so the dashboard empty state and the
 * projects page share the same form and refetch the same lists afterwards.
 */
export function CreateProjectDialog({ open, onOpenChange }: CreateProjectDialogProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [idea, setIdea] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [draft, setDraft] = useState<ProjectDraft | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const createMutation = useCreateProject();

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

  function reset() {
    setName('');
    setDescription('');
    setIdea('');
    setDraft(null);
    setDraftError(null);
  }

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();

    createMutation.mutate(
      { data: { name, description } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
          queryClient.invalidateQueries({ queryKey: getGetAnalyticsOverviewQueryKey() });
          toast({
            title: 'Project created',
            description: `${name} has been created successfully`,
          });
          onOpenChange(false);
          reset();
        },
        onError: (error) => {
          toast({
            title: 'Failed to create project',
            description: error.message,
            variant: 'destructive',
          });
        },
      },
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) reset();
      }}
    >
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
              onClick={() => onOpenChange(false)}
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
  );
}
