import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { formatDateTime } from '@/lib/utils';
import { hostingFetch, deploymentStatusLabel, isDeploymentActive, siteHostFor, statusStyles } from '@/lib/hosting-client';
import type { HostingDeployment } from '@/components/hosting-project-panel';
import { diagnoseDeployment, type DeployDiagnosis } from '@/lib/ai-client';
import { LIVE_REFETCH_MS } from '@/lib/live-query';
import { AlertCircle, Check, Loader2, RefreshCw, RotateCcw, Sparkles, Terminal } from 'lucide-react';

type DeploymentLog = {
  sequence: number;
  level: string;
  stage: string;
  message: string;
  createdAt: string | null;
};

type StepState = 'done' | 'active' | 'failed' | 'pending';

type BuildStep = {
  key: string;
  label: string;
  detail: string;
  at: string | null;
  state: StepState;
};

function buildSteps(
  deployment: HostingDeployment,
  providerProjectName: string | null,
  platformHostname?: string | null,
): BuildStep[] {
  const status = deployment.status;
  const failed = status === 'failed' || status === 'failure';
  const active = isDeploymentActive(status);
  const building = status === 'deploying' || status === 'building' || status === 'running';
  const ready = status === 'ready' || status === 'success';
  // The build runner reports its URL before Cloudflare has assigned the site's
  // address, so from then on the deploy step is the one still working.
  const waitingForAddress = building && Boolean(deployment.deploymentUrl);

  return [
    {
      key: 'queued',
      label: 'Queued',
      detail:
        deployment.trigger === 'redeploy'
          ? 'Redeploy requested'
          : deployment.trigger === 'rollback'
            ? 'Rollback requested'
            : 'Deployment requested',
      at: deployment.createdAt,
      state: 'done',
    },
    {
      key: 'build',
      label: 'Build',
      detail: 'AfuCloud clones the repository and runs the build command',
      at: deployment.startedAt ?? null,
      state: failed ? 'failed' : waitingForAddress || ready ? 'done' : building ? 'active' : 'pending',
    },
    {
      key: 'deploy',
      label: 'Deploy',
      detail: waitingForAddress
        ? 'Waiting for AfuCloud to assign the site address, then the preview opens'
        : 'Uploading the built assets to the AfuCloud edge',
      at: ready ? deployment.completedAt ?? null : null,
      state: failed ? 'pending' : ready ? 'done' : waitingForAddress ? 'active' : 'pending',
    },
    {
      key: 'live',
      label: 'Live',
      detail: providerProjectName
        ? `Served at ${siteHostFor(providerProjectName, platformHostname)}`
        : 'The site is reachable once the deployment finishes',
      at: ready ? deployment.completedAt ?? null : null,
      state: failed ? 'pending' : ready ? 'done' : 'pending',
    },
  ];
}

function stepIcon(state: StepState) {
  if (state === 'done') return <Check className="h-3.5 w-3.5" />;
  if (state === 'active') return <Loader2 className="h-3.5 w-3.5 animate-spin" />;
  if (state === 'failed') return <AlertCircle className="h-3.5 w-3.5" />;
  return <span className="block h-1.5 w-1.5 rounded-full bg-current" />;
}

function logTime(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-US', { hour12: false });
}

type Props = {
  projectId: string;
  providerProjectName: string | null;
  platformHostname?: string | null;
  deployments: HostingDeployment[];
  loading: boolean;
  error: string | null;
  selected: HostingDeployment | null;
  onSelect: (id: string) => void;
  onDeploy: () => void;
  deploying: boolean;
};

export function HostingBuildsTab({
  projectId,
  providerProjectName,
  platformHostname,
  deployments,
  loading,
  error,
  selected,
  onSelect,
  onDeploy,
  deploying,
}: Props) {
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const active = isDeploymentActive(selected?.status);
  const [diagnosis, setDiagnosis] = useState<DeployDiagnosis | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [diagnosisError, setDiagnosisError] = useState<string | null>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Production traffic follows the newest successful build, so that one is what
  // the site is serving and an older ready deployment is what a rollback restores.
  const lastReady =
    deployments.find(
      (item) => item.environment === 'production' && (item.status === 'ready' || item.status === 'success'),
    ) ?? null;
  const newest = deployments[0] ?? null;
  const newestFailed = newest?.status === 'failed' || newest?.status === 'failure';
  const selectedIsOlderReady = Boolean(
    selected &&
      lastReady &&
      selected.id !== lastReady.id &&
      selected.environment === 'production' &&
      (selected.status === 'ready' || selected.status === 'success'),
  );

  const actionMutation = useMutation({
    mutationFn: ({ deploymentId, action }: { deploymentId: string; action: 'redeploy' | 'rollback' }) =>
      hostingFetch<HostingDeployment>(
        `/v1/hosting/projects/${projectId}/deployments/${deploymentId}/${action}`,
        { method: 'POST' },
      ),
    onSuccess: (deployment, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'deployments', projectId] });
      void queryClient.invalidateQueries({ queryKey: ['hosting', 'projects'] });
      if (deployment?.id) onSelect(deployment.id);
      toast({
        title: variables.action === 'rollback' ? 'Rollback started' : 'Redeploy started',
        description: 'Follow the new deployment in the build steps.',
      });
    },
    onError: (error: Error) => {
      toast({ title: 'Could not start the deployment', description: error.message, variant: 'destructive' });
    },
  });

  const startAction = (deploymentId: string, action: 'redeploy' | 'rollback') => {
    if (actionMutation.isPending) return;
    actionMutation.mutate({ deploymentId, action });
  };

  // A diagnosis belongs to one deployment; switching deployments clears it.
  useEffect(() => {
    setDiagnosis(null);
    setDiagnosisError(null);
    setDiagnosing(false);
  }, [selected?.id]);

  const failed = selected?.status === 'failed' || selected?.status === 'failure';
  const canDiagnose = Boolean(selected) && (failed || Boolean(selected?.errorMessage));

  async function runDiagnosis() {
    if (!selected || diagnosing) return;
    setDiagnosing(true);
    setDiagnosisError(null);
    try {
      setDiagnosis(await diagnoseDeployment(selected.id));
    } catch (diagnosisFailure) {
      setDiagnosisError((diagnosisFailure as Error).message);
    } finally {
      setDiagnosing(false);
    }
  }

  const logsQuery = useQuery({
    queryKey: ['hosting', 'logs', selected?.id],
    queryFn: () => hostingFetch<{ logs: DeploymentLog[]; source: string }>(`/v1/hosting/deployments/${selected!.id}/logs`),
    enabled: Boolean(selected?.id),
    refetchInterval: active ? 4000 : LIVE_REFETCH_MS,
  });

  const logs = useMemo(
    () => (logsQuery.data?.logs ?? []).filter((log) => log.message.trim().length > 0),
    [logsQuery.data],
  );

  // Follow new output inside the terminal only, so the panel itself never jumps
  // away from the deployment summary at the top.
  useEffect(() => {
    const box = logBoxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [logs.length, selected?.id]);

  const steps = selected ? buildSteps(selected, providerProjectName, platformHostname) : [];

  return (
    <div className="space-y-4">
      {newestFailed && lastReady && (
        <div
          className="rounded-md border border-amber-500/30 bg-amber-500/10 p-3"
          data-testid="stable-build-banner"
        >
          <p className="text-sm font-medium text-foreground">The latest deployment failed.</p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {providerProjectName ? `${siteHostFor(providerProjectName, platformHostname)} is still serving` : 'The site is still serving'}{' '}
            the last successful build
            {lastReady.commitSha ? ` (${lastReady.commitSha.slice(0, 7)})` : ''} from{' '}
            {formatDateTime(lastReady.completedAt ?? lastReady.createdAt)}. Fix the cause and redeploy.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              onClick={() => startAction(newest!.id, 'redeploy')}
              disabled={actionMutation.isPending || deploying}
              data-testid="button-redeploy-latest"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Redeploy
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5"
          onClick={onDeploy}
          disabled={deploying}
          data-testid="button-panel-deploy"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {deploying ? 'Queueing…' : 'Deploy now'}
        </Button>
        <span className="text-xs text-muted-foreground">
          {deployments.length === 1 ? '1 deployment' : `${deployments.length} deployments`}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-5 md:grid-cols-[17rem_minmax(0,1fr)]">
        <div className="min-w-0 space-y-2">
          <h4 className="text-sm font-medium">Deployments</h4>
          {loading ? (
            <div className="h-16 animate-pulse rounded-md border border-border bg-muted" />
          ) : deployments.length === 0 ? (
            <p className="text-sm text-muted-foreground">No deployments yet. Deploy to start the first build.</p>
          ) : (
            <ul className="max-h-56 divide-y divide-border overflow-y-auto rounded-lg border border-border md:max-h-[30rem]">
              {deployments.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(item.id)}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted ${
                      item.id === selected?.id ? 'bg-primary/10' : ''
                    }`}
                    data-testid={`deployment-${item.id}`}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-foreground">
                        {item.commitMessage || item.branch}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {item.environment} · {formatDateTime(item.createdAt)}
                      </span>
                    </span>
                    <Badge className={statusStyles[item.status] ?? statusStyles.queued}>
                      {deploymentStatusLabel(item.status)}
                    </Badge>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>

        <div className="min-w-0 space-y-4">
          {!selected ? (
            <p className="text-sm text-muted-foreground">Select a deployment to follow its build step by step.</p>
          ) : (
            <>
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-medium">Build steps</h4>
                  <Badge className={statusStyles[selected.status] ?? statusStyles.queued}>
                    {deploymentStatusLabel(selected.status)}
                  </Badge>
                </div>
                <ol className="space-y-0" data-testid="build-steps">
                  {steps.map((step, index) => (
                    <li key={step.key} className="flex gap-3">
                      <div className="flex flex-col items-center">
                        <span
                          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
                            step.state === 'done'
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                              : step.state === 'active'
                                ? 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400'
                                : step.state === 'failed'
                                  ? 'border-destructive/40 bg-destructive/10 text-destructive'
                                  : 'border-border bg-muted text-muted-foreground'
                          }`}
                        >
                          {stepIcon(step.state)}
                        </span>
                        {index < steps.length - 1 && <span className="my-1 w-px flex-1 bg-border" />}
                      </div>
                      <div className="min-w-0 pb-4">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <p className="text-sm font-medium text-foreground">{step.label}</p>
                          {step.at && <span className="text-xs text-muted-foreground">{formatDateTime(step.at)}</span>}
                        </div>
                        <p className="text-xs text-muted-foreground">{step.detail}</p>
                      </div>
                    </li>
                  ))}
                </ol>
                {selected.errorMessage && (
                  <div className="rounded-md border border-destructive/30 bg-destructive/10 p-2.5">
                    <p className="text-xs text-destructive">{selected.errorMessage}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        onClick={() => startAction(selected.id, 'redeploy')}
                        disabled={actionMutation.isPending || deploying}
                        data-testid="button-redeploy"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Redeploy this build
                      </Button>
                      {lastReady && lastReady.id !== selected.id && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5"
                          onClick={() => startAction(lastReady.id, 'rollback')}
                          disabled={actionMutation.isPending || deploying}
                          data-testid="button-rollback"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Roll back to {lastReady.commitSha ? lastReady.commitSha.slice(0, 7) : 'stable build'}
                        </Button>
                      )}
                    </div>
                  </div>
                )}

                {selectedIsOlderReady && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted px-3 py-2">
                    <p className="text-xs text-muted-foreground">
                      A newer build is live. Roll back to this one to serve it again.
                    </p>
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      onClick={() => startAction(selected.id, 'rollback')}
                      disabled={actionMutation.isPending || deploying}
                      data-testid="button-rollback-to-build"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Roll back to this build
                    </Button>
                  </div>
                )}

                {canDiagnose && (
                  <div className="rounded-md border border-border bg-muted p-3" data-testid="deploy-doctor">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Sparkles className="h-4 w-4 text-primary" />
                        <h4 className="text-sm font-medium">AI Deploy Doctor</h4>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        onClick={runDiagnosis}
                        disabled={diagnosing}
                        data-testid="button-deploy-doctor"
                      >
                        {diagnosing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                        {diagnosing ? 'Diagnosing…' : diagnosis ? 'Diagnose again' : 'Diagnose this build'}
                      </Button>
                    </div>
                    {diagnosisError && <p className="mt-2 text-xs text-destructive">{diagnosisError}</p>}
                    {diagnosis ? (
                      <div className="mt-3 space-y-2" data-testid="deploy-doctor-result">
                        {diagnosis.cause && (
                          <p className="text-sm font-medium text-foreground">{diagnosis.cause}</p>
                        )}
                        <p className="text-sm text-muted-foreground">{diagnosis.explanation}</p>
                        {diagnosis.fixes.length > 0 && (
                          <ol className="list-decimal space-y-1 pl-5 text-sm text-foreground">
                            {diagnosis.fixes.map((fix, index) => (
                              <li key={`${index}-${fix}`}>{fix}</li>
                            ))}
                          </ol>
                        )}
                      </div>
                    ) : (
                      !diagnosing && (
                        <p className="mt-2 text-xs text-muted-foreground">
                          Reads the build log and names the most likely cause with the exact fix.
                        </p>
                      )
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-muted-foreground" />
                  <h4 className="text-sm font-medium">Build output</h4>
                  {active && <span className="text-xs text-muted-foreground">Live</span>}
                </div>
                <div
                  ref={logBoxRef}
                  className="max-h-[45vh] overflow-y-auto rounded-lg border border-border bg-black/25 p-3 font-mono text-xs leading-relaxed text-foreground sm:max-h-[30rem]"
                  data-testid="deployment-logs"
                >
                  {logsQuery.isLoading ? (
                    <p className="text-muted-foreground">Loading logs…</p>
                  ) : logsQuery.error ? (
                    <p className="text-destructive">{(logsQuery.error as Error).message}</p>
                  ) : logs.length === 0 ? (
                    <p className="text-muted-foreground">
                      {active ? 'Waiting for build output…' : 'No build output was recorded for this deployment.'}
                    </p>
                  ) : (
                    <>
                      {logs.map((log, index) => (
                        <p
                          key={`${log.sequence}-${index}`}
                          className={`grid grid-cols-[1.75rem_5.25rem_minmax(0,1fr)] items-baseline gap-x-3 ${
                            log.level === 'error' ? 'text-destructive' : undefined
                          }`}
                        >
                          <span className="select-none text-right text-muted-foreground">
                            {String(index + 1).padStart(2, '0')}
                          </span>
                          <span className="text-muted-foreground">{log.createdAt ? logTime(log.createdAt) : ''}</span>
                          <span className="whitespace-pre-wrap break-words">{log.message}</span>
                        </p>
                      ))}
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
