import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { hostingFetch } from '@/lib/hosting-client';
import { HostingEnvVars } from '@/components/hosting-env-vars';
import { FrameworkBadge } from '@/components/framework-logo';
import { Loader2, Save } from 'lucide-react';

type BuildSettingsProject = {
  id: string;
  framework?: string | null;
  runtime?: string | null;
  provider?: string | null;
  pausedAt?: string | null;
  rootDirectory?: string | null;
  installCommand?: string | null;
  buildCommand?: string | null;
  outputDirectory?: string | null;
};

type Props = {
  project: BuildSettingsProject;
  onSaved?: () => void;
};

/**
 * Lets a site owner correct the install/build/output commands AfuCloud picked,
 * so a repository whose detection guessed wrong can still be built and served.
 */
export function HostingSettingsTab({ project, onSaved }: Props) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [installCommand, setInstallCommand] = useState(project.installCommand ?? '');
  const [buildCommand, setBuildCommand] = useState(project.buildCommand ?? '');
  const [outputDirectory, setOutputDirectory] = useState(project.outputDirectory ?? '');

  useEffect(() => {
    setInstallCommand(project.installCommand ?? '');
    setBuildCommand(project.buildCommand ?? '');
    setOutputDirectory(project.outputDirectory ?? '');
  }, [project.id, project.installCommand, project.buildCommand, project.outputDirectory]);

  const saveMutation = useMutation({
    mutationFn: () =>
      hostingFetch(`/v1/hosting/projects/${project.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          installCommand: installCommand.trim() || null,
          buildCommand: buildCommand.trim() || null,
          outputDirectory: outputDirectory.trim() || null,
        }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'projects'] });
      toast({
        title: 'Build settings saved',
        description: 'Redeploy the site so the next build uses them.',
      });
      onSaved?.();
    },
    onError: (error: Error) => {
      toast({ title: 'Could not save the build settings', description: error.message, variant: 'destructive' });
    },
  });

  // Moving keeps everything the site already has — repository, build settings,
  // domains — and runs it in a container on the server AfuCloud owns instead of
  // publishing it to the provider.
  const moveMutation = useMutation({
    mutationFn: () =>
      hostingFetch(`/v1/hosting/projects/${project.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ provider: 'vps' }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'projects'] });
      toast({
        title: 'Moving this site to AfuCloud’s own server',
        description: 'It keeps serving from where it is until the new deployment answers.',
      });
      onSaved?.();
    },
    onError: (error: Error) => {
      toast({ title: 'Could not move this site', description: error.message, variant: 'destructive' });
    },
  });

  return (
    <div className="space-y-5">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          saveMutation.mutate();
        }}
      >
        <div className="rounded-md border border-border bg-muted px-3 py-2.5">
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] font-medium text-muted-foreground">
            <FrameworkBadge framework={project.framework} className="font-semibold text-foreground" />
            <span aria-hidden="true">·</span>
            <span>root</span>
            <span className="font-mono text-[11px] text-foreground">{project.rootDirectory ?? '.'}</span>
          </p>
          <p className="mt-1 text-[12px] font-medium leading-snug text-muted-foreground">
            AfuCloud fills these in from the repository. Change them when the build picks the wrong app or
            command — for example a workspace at artifacts/my-app — then redeploy.
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="site-install-command">Install command</Label>
          <Input
            id="site-install-command"
            value={installCommand}
            onChange={(event) => setInstallCommand(event.target.value)}
            placeholder="e.g. pnpm install"
            autoComplete="off"
            data-testid="input-project-install-command"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="site-build-command">Build command</Label>
          <Input
            id="site-build-command"
            value={buildCommand}
            onChange={(event) => setBuildCommand(event.target.value)}
            placeholder="e.g. pnpm --filter @workspace/app run build"
            autoComplete="off"
            data-testid="input-project-build-command"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="site-output-directory">Output directory</Label>
          <Input
            id="site-output-directory"
            value={outputDirectory}
            onChange={(event) => setOutputDirectory(event.target.value)}
            placeholder="e.g. artifacts/my-app/dist"
            autoComplete="off"
            data-testid="input-project-output-directory"
          />
          <p className="text-xs text-muted-foreground">
            Leave a field empty to let AfuCloud detect it. The output directory is the folder AfuCloud
            publishes, relative to the repository root.
          </p>
        </div>

        {saveMutation.error && (
          <p className="text-xs text-destructive">{(saveMutation.error as Error).message}</p>
        )}

        <div className="flex justify-end">
          <Button type="submit" className="gap-1.5" disabled={saveMutation.isPending} data-testid="button-save-build-settings">
            {saveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {saveMutation.isPending ? 'Saving…' : 'Save build settings'}
          </Button>
        </div>
      </form>

      {project.provider !== 'vps' && (project.runtime === 'static' || project.runtime === 'node') && (
        <div className="space-y-2 rounded-md border border-border px-3 py-2.5">
          <p className="text-[12px] font-semibold text-foreground">Where this site runs</p>
          <p className="text-[12px] font-medium leading-snug text-muted-foreground">
            This site is published to AfuCloud’s edge. Moving it runs it in a container on AfuCloud’s own
            server instead, keeping its repository, build settings and domains.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5"
            disabled={moveMutation.isPending || Boolean(project.pausedAt)}
            onClick={() => moveMutation.mutate()}
            data-testid="button-move-site-to-server"
          >
            {moveMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
            {moveMutation.isPending ? 'Moving…' : 'Move to AfuCloud’s own server'}
          </Button>
          {project.pausedAt && (
            <p className="text-xs text-muted-foreground">Resume this site before moving it.</p>
          )}
        </div>
      )}

      <HostingEnvVars projectId={project.id} />
    </div>
  );
}
