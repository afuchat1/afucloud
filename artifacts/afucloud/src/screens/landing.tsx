import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react';
import { Link } from '@/lib/navigation';
import { Image, Database, Globe2, Code2, ArrowRight, Check, Sparkles, Stethoscope, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AfuCloudLogo } from '@/components/afucloud-logo';
import { CompanyFooter } from '@/components/company-footer';
import { PublicMobileMenu, type PublicNavLink } from '@/components/public-mobile-menu';
import { useDashboardSessionVisibility } from '@/hooks/use-dashboard-session-visibility';
import { docsPathForSection } from '@/lib/docs-routes';

const landingNavigation: PublicNavLink[] = [
  { label: 'Features', href: '/#features' },
  { label: 'AI', href: '/#ai' },
  { label: 'API', href: '/#api' },
  { label: 'Pricing', href: '/#pricing' },
  { label: 'Docs', href: '/docs' },
  { label: 'Roadmap', href: '/roadmap' },
];

const products = [
  {
    icon: Image,
    title: 'Media delivery',
    description: 'Upload, manage, and deliver images, video and audio through one API.',
    docs: 'images',
  },
  {
    icon: Database,
    title: 'Object storage',
    description: 'Store and deliver files from organized containers.',
    docs: 'storage',
  },
  {
    icon: Globe2,
    title: 'Custom domains',
    description: 'Verify domains and manage DNS in one place.',
    docs: 'domains',
  },
];

type PricingPlan = {
  key: 'free' | 'pro' | 'business';
  name: string;
  price: string;
  period: string;
  trial: string | null;
  // Cloud plans cover API projects, storage, containers, keys and AfuChat
  // premium. Hosting is sold separately, on the hosting plans below.
  features: string[];
  cta: string;
  highlight?: boolean;
};

// AfuCloud cloud plans, plus AfuChat premium. Prices and the 7-day trial match
// the card plans sold in checkout.
const plans: PricingPlan[] = [
  {
    key: 'free',
    name: 'Free',
    price: '$0',
    period: 'forever',
    trial: null,
    features: ['2 API projects', '2 GB storage', '3 API keys'],
    cta: 'Get started',
  },
  {
    key: 'pro',
    name: 'Pro',
    price: '$12',
    period: '/month',
    trial: '7-day free trial',
    features: ['10 API projects', '100 GB storage', '25 storage containers', '50 API keys', 'AfuChat Gold premium included'],
    cta: 'Choose Pro',
    highlight: true,
  },
  {
    key: 'business',
    name: 'Business',
    price: '$39',
    period: '/month',
    trial: '7-day free trial',
    features: ['50 API projects', '500 GB storage', '100 storage containers', '250 API keys', 'AfuChat Platinum premium included'],
    cta: 'Choose Business',
  },
];

// AfuCloud Hosting is its own product with its own monthly plans. Prices and
// limits are the Cloud Hosting docs' plans, and the platform enforces exactly
// these numbers (sites kept active, custom domains, builds per month).
type HostingPricingPlan = {
  key: 'starter' | 'business' | 'agency';
  name: string;
  price: string;
  description: string;
  features: string[];
  highlight?: boolean;
};

const hostingPlans: HostingPricingPlan[] = [
  {
    key: 'starter',
    name: 'Starter',
    price: '$3',
    description: 'Developers and small businesses hosting a few websites.',
    features: [
      '3 projects',
      '2 GB storage',
      'Up to 3 custom domains',
      'Up to 300 builds per month',
      'GitHub integration, previews and SSL/HTTPS',
      'Environment variables and deployment history',
    ],
  },
  {
    key: 'business',
    name: 'Business',
    price: '$8',
    description: 'Growing businesses managing several projects.',
    features: [
      '10 projects',
      '10 GB storage',
      'Up to 10 custom domains',
      'Up to 1,000 builds per month',
      'Deployment history and rollback',
      'Analytics and priority support',
    ],
    highlight: true,
  },
  {
    key: 'agency',
    name: 'Agency',
    price: '$20',
    description: 'Agencies and teams managing sites for multiple clients.',
    features: [
      '30 projects',
      '30 GB storage',
      'Up to 30 custom domains',
      'Up to 3,000 builds per month',
      'Deployment history and rollback',
      'Client project management and priority support',
    ],
  },
];

export default function LandingPage() {
  const session = useDashboardSessionVisibility();
  const isSignedIn = session === 'authenticated';
  const canShowAccountActions = isSignedIn || session === 'unauthenticated';
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  // Paid plans start the card checkout straight from the pricing cards.
  const checkoutMutation = useMutation({
    mutationFn: (planKey: Exclude<PricingPlan['key'], 'free'>) =>
      customFetch<{ purchaseUrl: string }>('/api/v1/billing/checkout', {
        method: 'POST',
        body: JSON.stringify({ planKey }),
      }),
    onSuccess: ({ purchaseUrl }) => {
      window.location.assign(purchaseUrl);
    },
    onError: (error: Error) => {
      setCheckoutError(error.message);
    },
  });
  const startCheckout = (planKey: PricingPlan['key']) => {
    if (planKey === 'free') return;
    setCheckoutError(null);
    checkoutMutation.mutate(planKey);
  };
  // Hosting is bought on its own product, so it has its own checkout.
  const hostingCheckoutMutation = useMutation({
    mutationFn: (planKey: HostingPricingPlan['key']) =>
      customFetch<{ purchaseUrl: string }>('/api/v1/billing/hosting/checkout', {
        method: 'POST',
        body: JSON.stringify({ planKey }),
      }),
    onSuccess: ({ purchaseUrl }) => {
      window.location.assign(purchaseUrl);
    },
    onError: (error: Error) => {
      setCheckoutError(error.message);
    },
  });
  const startHostingCheckout = (planKey: HostingPricingPlan['key']) => {
    setCheckoutError(null);
    hostingCheckoutMutation.mutate(planKey);
  };

  return (
    <div className="min-h-screen bg-background text-foreground font-sans">
      {/* Nav */}
      <header className="border-b border-border/50 bg-background/80 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <AfuCloudLogo className="h-8 w-8" />
            <span className="text-[15px] font-semibold tracking-tight">AfuCloud</span>
          </div>
          <nav className="hidden md:flex items-center gap-6 text-sm text-muted-foreground">
            <a href="#features" className="hover:text-foreground transition-colors">Features</a>
            <a href="#ai" className="hover:text-foreground transition-colors">AI</a>
            <a href="#api" className="hover:text-foreground transition-colors">API</a>
            <a href="#pricing" className="hover:text-foreground transition-colors">Pricing</a>
            <Link href="/docs" className="hover:text-foreground transition-colors">Docs</Link>
            <Link href="/roadmap" className="hover:text-foreground transition-colors">Roadmap</Link>
          </nav>
          <div className="flex items-center gap-2 sm:gap-3">
            {session === 'unauthenticated' && (
              <>
                <Link href="/login" className="hidden sm:block">
                  <Button variant="ghost" size="sm">Sign in</Button>
                </Link>
                <Link href="/register">
                  <Button size="sm">Get started</Button>
                </Link>
              </>
            )}
            {isSignedIn && (
              <Link href="/dashboard">
                <Button size="sm">Dashboard</Button>
              </Link>
            )}
            <PublicMobileMenu links={landingNavigation} />
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="max-w-6xl mx-auto px-6 pt-24 pb-20 text-center">
        <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground mb-8">
          <span className="h-1.5 w-1.5 rounded-full bg-primary" />
          One platform for every file
        </div>
        <h1 className="text-5xl md:text-6xl font-bold tracking-tight text-foreground mb-6 leading-[1.1]">
          Media storage API<br />
          <span className="text-primary">for developers</span>
        </h1>
        <p className="text-lg text-muted-foreground max-w-2xl mx-auto mb-10 leading-relaxed">
          Upload, manage, and deliver images, video, audio and files of any format through one API.
        </p>
        <div className="flex items-center justify-center gap-4">
          {canShowAccountActions && (
            <Link href={isSignedIn ? '/dashboard' : '/register'}>
              <Button size="lg" className="gap-2 h-11 px-6">
                {isSignedIn ? 'Open dashboard' : 'Start for free'}
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
          )}
          <Link href="/docs">
            <Button variant="outline" size="lg" className="gap-2 h-11 px-6">
              <Code2 className="h-4 w-4" />
              View docs
            </Button>
          </Link>
        </div>
        <p className="mt-6 text-xs text-muted-foreground">Free plan available · 1 hosted project and 250 MB storage</p>
      </section>

      {/* Feature grid */}
      <section id="features" className="max-w-6xl mx-auto px-6 py-20">
        <div className="text-center mb-14">
          <h2 className="text-3xl font-bold tracking-tight mb-3">AfuCloud products</h2>
          <p className="text-muted-foreground max-w-xl mx-auto">
            Media delivery, object storage, and custom domains.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {products.map((product) => (
            <div key={product.title} className="rounded-xl border border-border bg-card p-6 space-y-3">
              <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center">
                <product.icon className="h-4.5 w-4.5 text-primary" strokeWidth={2} />
              </div>
              <h3 className="font-semibold text-sm text-foreground">{product.title}</h3>
              <p className="text-sm text-muted-foreground leading-relaxed">{product.description}</p>
            </div>
          ))}
        </div>
      </section>

      {/* AI built in */}
      <section id="ai" className="border-y border-border bg-card py-20">
        <div className="mx-auto max-w-6xl px-6">
          <div className="mb-14 text-center">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-primary">AI built in</p>
            <h2 className="mb-3 text-3xl font-bold tracking-tight">An AI teammate on every screen</h2>
            <p className="mx-auto max-w-xl text-muted-foreground">
              Running on your own account data, so answers match the projects, deployments and plan you actually have.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
            <div className="space-y-3 rounded-xl border border-border bg-background p-6">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10">
                <Sparkles className="h-4.5 w-4.5 text-primary" strokeWidth={2} />
              </div>
              <h3 className="text-sm font-semibold text-foreground">Dashboard Copilot</h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Ask about your projects, hosting, limits or what to build next — it already knows your account.
              </p>
            </div>
            <div className="space-y-3 rounded-xl border border-border bg-background p-6">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10">
                <Stethoscope className="h-4.5 w-4.5 text-primary" strokeWidth={2} />
              </div>
              <h3 className="text-sm font-semibold text-foreground">Deploy Doctor</h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                When a build fails, it reads the log and names the cause with the exact fix, in plain English.
              </p>
            </div>
            <div className="space-y-3 rounded-xl border border-border bg-background p-6">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10">
                <Wand2 className="h-4.5 w-4.5 text-primary" strokeWidth={2} />
              </div>
              <h3 className="text-sm font-semibold text-foreground">Project starter</h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Describe an idea in one line and get a named project with a description and feature list.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* API docs entry point */}
      <section id="api" className="border-y border-border bg-card py-16">
        <div className="mx-auto max-w-3xl px-6 text-center">
          <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-primary">API</p>
          <h2 className="mb-3 text-3xl font-bold tracking-tight">Need implementation details?</h2>
          <p className="mb-6 text-muted-foreground">Find upload steps, authentication, and endpoints in the docs.</p>
          <Link href={docsPathForSection('quickstart')}>
            <Button variant="outline" className="gap-2">
              <Code2 className="h-4 w-4" />
              View docs
              <ArrowRight className="h-4 w-4" />
            </Button>
          </Link>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="max-w-6xl mx-auto px-6 py-20">
        <div className="text-center mb-14">
          <h2 className="text-3xl font-bold tracking-tight mb-3">Simple, transparent pricing</h2>
          <p className="text-muted-foreground">
            Two products, sold separately: AfuCloud cloud plans for API projects and storage, and AfuCloud Hosting for
            the websites you publish.
          </p>
        </div>
        <p className="mx-auto mb-4 max-w-5xl text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          AfuCloud cloud
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 max-w-5xl mx-auto">
          {plans.map((plan) => (
            <div
              key={plan.name}
              className={`rounded-xl border p-6 space-y-5 ${
                plan.highlight
                  ? 'border-primary bg-primary/5 ring-1 ring-primary/20'
                  : 'border-border bg-card'
              }`}
            >
              {plan.highlight && (
                <div className="inline-flex rounded-full bg-primary px-2.5 py-0.5 text-[10px] font-semibold text-primary-foreground uppercase tracking-wide">
                  Most popular
                </div>
              )}
              <div>
                <p className="text-sm font-medium text-muted-foreground">{plan.name}</p>
                <p className="text-3xl font-bold tracking-tight mt-1">
                  {plan.price}
                  <span className="ml-1 text-sm font-normal text-muted-foreground">{plan.period}</span>
                </p>
                {plan.trial && <p className="mt-1 text-xs font-medium text-primary">{plan.trial}</p>}
              </div>
              <ul className="space-y-2 text-sm text-muted-foreground">
                {plan.features.map((feature) => (
                  <li key={feature} className="flex items-center gap-2">
                    <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                    {feature}
                  </li>
                ))}
              </ul>
              {canShowAccountActions && (
                plan.key === 'free' ? (
                  <Link href={isSignedIn ? '/dashboard' : '/register'}>
                    <Button className="w-full" variant="outline" size="sm">
                      {isSignedIn ? 'Open dashboard' : plan.cta}
                    </Button>
                  </Link>
                ) : isSignedIn ? (
                  <Button
                    className="w-full"
                    variant={plan.highlight ? 'default' : 'outline'}
                    size="sm"
                    disabled={checkoutMutation.isPending}
                    onClick={() => startCheckout(plan.key)}
                  >
                    {checkoutMutation.isPending && checkoutMutation.variables === plan.key
                      ? 'Opening checkout…'
                      : plan.cta}
                  </Button>
                ) : (
                  <Link href={`/register?plan=${plan.key}`}>
                    <Button className="w-full" variant={plan.highlight ? 'default' : 'outline'} size="sm">
                      {plan.cta}
                    </Button>
                  </Link>
                )
              )}
            </div>
          ))}
        </div>
        {/* AfuCloud Hosting, included with the cloud plans */}
        <div className="mt-16">
          <div className="mx-auto mb-6 max-w-5xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">AfuCloud Hosting</p>
            <h3 className="mt-1 text-xl font-bold tracking-tight">Website hosting, included with your plan</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Connect a GitHub repository and AfuCloud builds and serves your frontend. Your cloud plan includes the
              matching hosting tier, and a bigger hosting plan adds more sites, domains and builds. Every limit below is
              the limit your account actually gets.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 max-w-6xl mx-auto">
            <div className="rounded-xl border border-border bg-card p-6 space-y-5">
              <div>
                <p className="text-sm font-medium text-muted-foreground">Free</p>
                <p className="text-3xl font-bold tracking-tight mt-1">
                  $0
                  <span className="ml-1 text-sm font-normal text-muted-foreground">forever</span>
                </p>
              </div>
              <ul className="space-y-2 text-sm text-muted-foreground">
                {[
                  '1 project',
                  '250 MB storage',
                  '1 custom domain',
                  'Up to 100 builds per month',
                  'An AfuCloud subdomain',
                  'Community support',
                ].map((feature) => (
                  <li key={feature} className="flex items-center gap-2">
                    <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                    {feature}
                  </li>
                ))}
              </ul>
              {canShowAccountActions && (
                <Link href={isSignedIn ? '/hosting' : '/register'}>
                  <Button className="w-full" variant="outline" size="sm">
                    {isSignedIn ? 'Open hosting' : 'Start free'}
                  </Button>
                </Link>
              )}
            </div>
            {hostingPlans.map((plan) => (
              <div
                key={plan.key}
                className={`rounded-xl border p-6 space-y-5 ${
                  plan.highlight
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/20'
                    : 'border-border bg-card'
                }`}
              >
                <div>
                  <p className="text-sm font-medium text-muted-foreground">{plan.name}</p>
                  <p className="text-3xl font-bold tracking-tight mt-1">
                    {plan.price}
                    <span className="ml-1 text-sm font-normal text-muted-foreground">/month</span>
                  </p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">{plan.description}</p>
                </div>
                <ul className="space-y-2 text-sm text-muted-foreground">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-center gap-2">
                      <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                      {feature}
                    </li>
                  ))}
                </ul>
                {canShowAccountActions && (
                  isSignedIn ? (
                    <Button
                      className="w-full"
                      variant={plan.highlight ? 'default' : 'outline'}
                      size="sm"
                      disabled={hostingCheckoutMutation.isPending}
                      onClick={() => startHostingCheckout(plan.key)}
                    >
                      {hostingCheckoutMutation.isPending && hostingCheckoutMutation.variables === plan.key
                        ? 'Opening checkout…'
                        : `Choose ${plan.name}`}
                    </Button>
                  ) : (
                    <Link href="/register">
                      <Button className="w-full" variant={plan.highlight ? 'default' : 'outline'} size="sm">
                        Choose {plan.name}
                      </Button>
                    </Link>
                  )
                )}
              </div>
            ))}
          </div>
        </div>
        {checkoutError && (
          <p role="alert" className="mx-auto mt-5 max-w-2xl rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2 text-center text-xs text-destructive">
            Could not start checkout: {checkoutError}
          </p>
        )}
        <p className="mx-auto mt-5 max-w-2xl text-center text-xs leading-5 text-muted-foreground">
          Cloud plans and hosting plans are billed separately, so you only pay for the product you need. Prices are in
          US dollars, billed monthly.
        </p>
        <p className="mx-auto mt-1.5 flex max-w-2xl flex-wrap items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Payment method:</span>
          card payment (Visa, Mastercard, American Express) through our secure checkout.
        </p>
      </section>

      {/* CTA */}
       <section className="bg-primary">
        <div className="max-w-6xl mx-auto px-6 py-16 text-center">
          <h2 className="text-3xl font-bold text-primary-foreground mb-4 tracking-tight">Ready to start building?</h2>
          <p className="text-primary-foreground/75 mb-8 max-w-md mx-auto">
            Create an account to start storing and delivering any file — images, video, audio and more.
          </p>
          <div className="flex items-center justify-center gap-4">
            {canShowAccountActions && (
              <Link href={isSignedIn ? '/dashboard' : '/register'}>
                <Button size="lg" variant="secondary" className="gap-2 h-11 px-6">
                  {isSignedIn ? 'Open dashboard' : 'Create free account'}
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
            )}
            <Link href="/docs">
              <Button size="lg" variant="outline" className="gap-2 h-11 px-6 border-primary-foreground/30 text-primary-foreground hover:bg-primary-foreground/10 hover:text-primary-foreground">
                Read the docs
              </Button>
            </Link>
          </div>
        </div>
      </section>

      <CompanyFooter isSignedIn={isSignedIn} canShowAccountActions={canShowAccountActions} />
    </div>
  );
}
