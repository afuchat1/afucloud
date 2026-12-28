import { useMutation, useQuery } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { formatBytes } from '@/lib/utils';

/**
 * AfuCloud Hosting follows the account's cloud plan: Standard includes Starter,
 * Pro includes Business and Platinum includes Agency, and a bigger hosting plan
 * can be bought on its own. The plans and limits here are the ones the platform
 * enforces (sites kept active, custom domains, builds per month).
 */
export type HostingPlanKey = 'free' | 'starter' | 'business' | 'agency';

type HostingPlan = {
  key: HostingPlanKey;
  name: string;
  description: string;
  monthlyPriceUsd: number;
  projects: number;
  storageBytes: number;
  customDomains: number;
  buildsPerMonth: number;
  features: string[];
};

type HostingSummary = {
  planKey: HostingPlanKey;
  plan: HostingPlan;
  /** The allowance comes from the account's cloud plan, not a hosting subscription. */
  includedByPlan: boolean;
  subscription: null | {
    planKey: string;
    status: string;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    manageUrl: string | null;
    checkoutPending: boolean;
  };
  checkoutConfigured: boolean;
  plans: HostingPlan[];
  usage: {
    projects: number;
    customDomains: number;
    buildsThisMonth: number;
  };
};

function usageLine(label: string, used: number, limit: number) {
  return `${label} ${used} of ${limit}`;
}

export function HostingPlanSection() {
  const hostingQuery = useQuery({
    queryKey: ['billing', 'hosting'],
    queryFn: () => customFetch<HostingSummary>('/api/v1/billing/hosting'),
    refetchOnMount: 'always',
  });

  const checkoutMutation = useMutation({
    mutationFn: (planKey: Exclude<HostingPlanKey, 'free'>) =>
      customFetch<{ purchaseUrl: string }>('/api/v1/billing/hosting/checkout', {
        method: 'POST',
        body: JSON.stringify({ planKey }),
      }),
    onSuccess: ({ purchaseUrl }) => {
      window.location.assign(purchaseUrl);
    },
  });

  const summary = hostingQuery.data;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-foreground">AfuCloud Hosting</p>
        <p className="text-xs text-muted-foreground">Included with your cloud plan</p>
      </div>

      {hostingQuery.isLoading && (
        <p className="text-sm text-muted-foreground">Loading your hosting plan…</p>
      )}
      {hostingQuery.isError && (
        <p role="alert" className="rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          Could not load your hosting plan: {(hostingQuery.error as Error).message}
        </p>
      )}

      {summary && (
        <>
          <div className="rounded-md border border-border bg-muted/30 p-4">
            <p className="text-xs text-muted-foreground">Current hosting plan</p>
            <p className="mt-1 text-lg font-semibold text-foreground">{summary.plan.name}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {summary.includedByPlan
                ? 'Included with your AfuChat plan'
                : summary.plan.monthlyPriceUsd > 0
                  ? `$${summary.plan.monthlyPriceUsd}/month · ${summary.subscription?.status ?? 'pending'}`
                  : 'Free forever'}
            </p>
            <p className="mt-2 text-xs text-muted-foreground">
              {[
                usageLine('sites', summary.usage.projects, summary.plan.projects),
                usageLine('custom domains', summary.usage.customDomains, summary.plan.customDomains),
                usageLine('builds this month', summary.usage.buildsThisMonth, summary.plan.buildsPerMonth),
                `storage ${formatBytes(summary.plan.storageBytes)}`,
              ].join(' · ')}
            </p>
            {summary.subscription?.manageUrl && (
              <a
                href={summary.subscription.manageUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-block text-xs font-medium text-primary hover:underline"
              >
                Manage or cancel your hosting plan on Whop
              </a>
            )}
          </div>

          {!summary.checkoutConfigured && (
            <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              Hosting checkout is not configured yet. The free hosting plan stays available.
            </p>
          )}

          {checkoutMutation.isError && (
            <p role="alert" className="rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              Could not start hosting checkout: {(checkoutMutation.error as Error).message}
            </p>
          )}

          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            {summary.plans.map((plan) => {
              const isCurrent = summary.planKey === plan.key;
              const isPaid = plan.key !== 'free';
              return (
                <div
                  key={plan.key}
                  className={`flex flex-col rounded-lg border p-4 ${isCurrent ? 'border-primary ring-1 ring-primary/20' : 'border-border'}`}
                >
                  <h3 className="text-sm font-semibold text-foreground">{plan.name}</h3>
                  <p className="mt-2 text-2xl font-semibold tracking-tight text-foreground">
                    ${plan.monthlyPriceUsd}
                    <span className="ml-1 text-xs font-normal text-muted-foreground">
                      {isPaid ? '/month' : 'forever'}
                    </span>
                  </p>
                  <p className="mt-1 min-h-10 text-xs leading-5 text-muted-foreground">{plan.description}</p>
                  <ul className="my-4 space-y-2 text-xs text-muted-foreground">
                    {plan.features.map((feature) => (
                      <li key={feature} className="flex items-center gap-2">
                        <span className="h-1.5 w-1.5 rounded-full bg-primary/70" aria-hidden="true" />
                        {feature}
                      </li>
                    ))}
                  </ul>
                  {isCurrent ? (
                    <Button type="button" variant="outline" disabled className="w-full">
                      Current plan
                    </Button>
                  ) : !isPaid ? (
                    <Button type="button" variant="outline" disabled className="w-full">
                      Included
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant={plan.key === 'business' ? 'default' : 'outline'}
                      className="w-full"
                      disabled={!summary.checkoutConfigured || checkoutMutation.isPending}
                      onClick={() => checkoutMutation.mutate(plan.key as Exclude<HostingPlanKey, 'free'>)}
                    >
                      {checkoutMutation.isPending && checkoutMutation.variables === plan.key
                        ? 'Opening checkout…'
                        : summary.checkoutConfigured
                          ? `Choose ${plan.name}`
                          : 'Checkout unavailable'}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
