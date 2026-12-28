import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * The one-tier option. A single AfuChat plan covers AfuChat, Engagera AI and
 * AfuCloud with every feature, so it costs more than buying one product on its
 * own. Billing shows it beside the single-product plans so a customer can pick
 * hosting only, AfuCloud cloud only, or everything in one tier.
 *
 * The plans, prices and AfuCloud limits come from the billing API, which mirrors
 * AfuChat's plan rows, so this section never advertises something the platform
 * does not grant.
 */
export type BundlePlan = {
  key: 'standard' | 'pro' | 'platinum';
  tier: string | null;
  name: string;
  description: string;
  acoinPrice: number;
  durationDays: number;
  afucloudFeatures: string[];
};

export type BundleSummary = {
  products: { key: string; name: string }[];
  plans: BundlePlan[];
  subscription: { planKey: BundlePlan['key'] } | null;
  upgradeUrl: string;
} | null;

function formatAcoins(amount: number) {
  return amount.toLocaleString('en-US');
}

function durationLabel(days: number) {
  if (days === 365) return '/year';
  if (days % 30 === 0) {
    const months = days / 30;
    return months === 1 ? '/month' : `/${months} months`;
  }
  return `/${days} days`;
}

export function EcosystemPlanSection({ ecosystem }: { ecosystem: BundleSummary }) {
  if (!ecosystem || ecosystem.plans.length === 0) return null;

  const productNames = ecosystem.products.map(product => product.name).join(', ');
  const currentKey = ecosystem.subscription?.planKey ?? null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-foreground">Everything in one tier</p>
        <p className="text-xs text-muted-foreground">All products, every feature</p>
      </div>
      <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
        One subscription covers {productNames} and every feature of each. It costs more than a
        single product, so take it only when you want everything in one place.
      </p>
      <div className="grid gap-3 md:grid-cols-3">
        {ecosystem.plans.map((plan) => {
          const isCurrent = currentKey === plan.key;
          return (
            <div
              key={plan.key}
              className={`flex flex-col rounded-lg border p-4 ${isCurrent ? 'border-primary ring-1 ring-primary/20' : 'border-border'}`}
            >
              <h3 className="text-sm font-semibold text-foreground">{plan.name}</h3>
              <p className="mt-2 text-2xl font-semibold tracking-tight text-foreground">
                {formatAcoins(plan.acoinPrice)}
                <span className="ml-1 text-xs font-normal text-muted-foreground">
                  ACoins{durationLabel(plan.durationDays)}
                </span>
              </p>
              <p className="mt-1 min-h-10 text-xs leading-5 text-muted-foreground">{plan.description}</p>
              <ul className="my-4 space-y-2 text-xs text-muted-foreground">
                <li className="flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-primary/70" aria-hidden="true" />
                  AfuChat, Engagera AI and AfuCloud in one subscription
                </li>
                <li className="flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-primary/70" aria-hidden="true" />
                  Every AfuChat {plan.name} feature
                </li>
                {plan.afucloudFeatures.map((feature) => (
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
              ) : (
                <a href={ecosystem.upgradeUrl} target="_blank" rel="noreferrer" className="mt-auto">
                  <Button type="button" variant="outline" className="w-full gap-1.5">
                    Subscribe on AfuChat
                    <ExternalLink className="h-3 w-3" />
                  </Button>
                </a>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        Paid in ACoins on AfuChat. The same subscription unlocks the matching AfuCloud allowance here.
      </p>
    </div>
  );
}
