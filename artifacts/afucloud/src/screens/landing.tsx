import { Link } from '@/lib/navigation';
import {
  ArrowRight,
  Check,
  ChevronRight,
  Code2,
  Database,
  Globe2,
  Image as ImageIcon,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Wand2,
  Zap,
} from 'lucide-react';
import { AfuCloudLogo } from '@/components/afucloud-logo';
import { CompanyFooter } from '@/components/company-footer';
import { HostingConsolePreview } from '@/components/landing/hosting-console-preview';
import { MintBackdrop } from '@/components/landing/mint-backdrop';
import { useDashboardSessionVisibility } from '@/hooks/use-dashboard-session-visibility';
import { docsPathForSection } from '@/lib/docs-routes';

const products = [
  {
    icon: ImageIcon,
    title: 'Image delivery',
    description: 'Upload, manage, and deliver images through one API.',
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

const platformPromises = [
  { icon: 'logo', label: 'Reliable Hosting' },
  { icon: Zap, label: 'Fast Deployment' },
  { icon: ShieldCheck, label: 'Secure by Design' },
] as const;

const plans = [
  {
    key: 'free',
    name: 'Free',
    price: 'Free',
    period: 'forever',
    trial: null,
    description: 'For trying AfuCloud and small projects.',
    features: ['2 projects', '2 storage containers', '3 API keys', '10 MB max file size'],
    cta: 'Get started',
  },
  {
    key: 'standard',
    name: 'Standard',
    price: '299 ACoins',
    period: '/30 days',
    trial: null,
    description: 'Essential premium features for casual users.',
    features: ['All AfuChat Standard features', '5 hosting projects', '10 storage containers', '25 API keys', '50 MB max file size'],
    cta: 'Upgrade in AfuChat',
  },
  {
    key: 'pro',
    name: 'Pro',
    price: '599 ACoins',
    period: '/30 days',
    trial: null,
    description: 'Enhanced features for active creators.',
    features: ['All AfuChat Pro features', '15 hosting projects', '30 storage containers', '75 API keys', '100 MB max file size'],
    cta: 'Upgrade in AfuChat',
    highlight: true,
  },
  {
    key: 'platinum',
    name: 'Platinum',
    price: '2,500 ACoins',
    period: '/year',
    trial: null,
    description: 'Ultimate access with all premium features.',
    features: ['All AfuChat Platinum features', '50 hosting projects', '100 storage containers', '250 API keys', '250 MB max file size'],
    cta: 'Upgrade in AfuChat',
  },
];

export default function LandingPage() {
  const session = useDashboardSessionVisibility();
  const isSignedIn = session === 'authenticated';
  const canShowAccountActions = isSignedIn || session === 'unauthenticated';
  const accountHref = isSignedIn ? '/dashboard' : '/register';

  return (
    <div className="min-h-screen bg-[#FAFDFC] text-[#0A1017] font-sans">
      {/* Hero */}
      <section className="relative isolate overflow-hidden">
        <MintBackdrop />

        <div className="relative mx-auto max-w-[1180px] px-5 pb-12 pt-7 sm:px-8 sm:pb-16">
          <header className="flex items-center justify-between gap-8">
            <div className="flex items-center gap-3.5 sm:gap-4">
              <AfuCloudLogo className="h-12 w-12 sm:h-16 sm:w-16 lg:h-[68px] lg:w-[68px]" />
              <div>
                <p className="font-display text-[26px] font-bold leading-none tracking-tight text-[#0A1017] sm:text-[34px] lg:text-[36px]">
                  AfuCloud
                </p>
                <p className="mt-1.5 text-[12px] font-medium tracking-[0.02em] text-[#07965B] sm:text-[13px]">
                  Host. Deploy. Grow.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-6">
              <span aria-hidden="true" className="hidden h-[68px] w-px bg-[#07965B]/35 lg:block" />
              <h1 className="hidden text-left text-[17px] leading-[1.5] text-[#2B3440] md:block lg:text-[18px]">
                Powering the next generation
                <span className="block text-[19px] font-semibold text-[#07965B] lg:text-[20px]">of African innovation</span>
              </h1>
            </div>
          </header>

          <h1 className="mt-6 text-[19px] leading-[1.45] text-[#2B3440] md:hidden">
            Powering the next generation
            <span className="block font-semibold text-[#07965B]">of African innovation</span>
          </h1>

          <div className="mt-8 sm:mt-10">
            <HostingConsolePreview />
          </div>

          {/* Platform promises */}
          <div className="mt-8 flex flex-col gap-6 sm:mt-10 lg:flex-row lg:items-center lg:justify-between">
            <ul className="flex flex-wrap items-center gap-x-6 gap-y-4 sm:gap-x-8">
              {platformPromises.map((promise, index) => (
                <li key={promise.label} className="flex items-center gap-6 sm:gap-8">
                  {index > 0 && <span aria-hidden="true" className="h-7 w-px bg-[#0A1017]/12" />}
                  <span className="flex items-center gap-2.5">
                    {promise.icon === 'logo' ? (
                      <AfuCloudLogo className="h-[22px] w-[22px]" />
                    ) : (
                      <promise.icon className="h-[22px] w-[22px] text-[#07965B]" strokeWidth={2.4} aria-hidden="true" />
                    )}
                    <span className="text-[15px] font-medium text-[#0A1017]">{promise.label}</span>
                  </span>
                </li>
              ))}
            </ul>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <Link
                href="/docs"
                className="text-sm font-medium text-[#4B5A55] transition-colors hover:text-[#0A1017]"
              >
                Docs
              </Link>
              <a
                href="#pricing"
                className="text-sm font-medium text-[#4B5A55] transition-colors hover:text-[#0A1017]"
              >
                Pricing
              </a>
              {canShowAccountActions && (
                <Link
                  href={isSignedIn ? '/dashboard' : '/login'}
                  className="text-sm font-medium text-[#4B5A55] transition-colors hover:text-[#0A1017]"
                >
                  {isSignedIn ? 'Dashboard' : 'Sign in'}
                </Link>
              )}
              <Link
                href={accountHref}
                className="group inline-flex items-center gap-2.5 rounded-full bg-[#07965B] px-6 py-3 text-[15px] font-semibold text-white shadow-[0_10px_24px_-12px_rgba(7,150,91,0.9)] transition-colors hover:bg-[#067F4D]"
              >
                cloud.afuchat.com
                <ChevronRight
                  className="h-4 w-4 transition-transform group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Products */}
      <section id="features" className="mx-auto max-w-[1180px] px-5 py-16 sm:px-8">
        <div className="mb-10 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-[#07965B]">Platform</p>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-[#0A1017]">AfuCloud products</h2>
          </div>
          <p className="max-w-md text-[15px] leading-relaxed text-[#5B6B66]">
            Image delivery, object storage, and custom domains — one account, one dashboard.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {products.map((product) => (
            <div
              key={product.title}
              className="group rounded-xl border border-[#E4EFEA] bg-white p-6 transition-colors hover:border-[#B7E6D2]"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EAF9F2]">
                <product.icon className="h-4.5 w-4.5 text-[#07965B]" strokeWidth={2} aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-[15px] font-semibold text-[#0A1017]">{product.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[#5B6B66]">{product.description}</p>
              <Link
                href={docsPathForSection(product.docs)}
                className="mt-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-[#07965B] hover:underline"
              >
                How it works
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
            </div>
          ))}
        </div>
      </section>

      {/* AI built in */}
      <section id="ai" className="border-y border-[#E0F1E9] bg-[#F2FBF7] py-16">
        <div className="mx-auto max-w-[1180px] px-5 sm:px-8">
          <div className="mb-10 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-[#07965B]">AI built in</p>
              <h2 className="mt-2 text-3xl font-bold tracking-tight text-[#0A1017]">An AI teammate on every screen</h2>
            </div>
            <p className="max-w-md text-[15px] leading-relaxed text-[#5B6B66]">
              Running on your own account data, so answers match the projects, deployments and plan you actually have.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-[#D8EDE4] bg-white p-6">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EAF9F2]">
                <Sparkles className="h-4.5 w-4.5 text-[#07965B]" strokeWidth={2} aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-[15px] font-semibold text-[#0A1017]">Dashboard Copilot</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[#5B6B66]">
                Ask about your projects, hosting, limits or what to build next — it already knows your account.
              </p>
            </div>
            <div className="rounded-xl border border-[#D8EDE4] bg-white p-6">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EAF9F2]">
                <Stethoscope className="h-4.5 w-4.5 text-[#07965B]" strokeWidth={2} aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-[15px] font-semibold text-[#0A1017]">Deploy Doctor</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[#5B6B66]">
                When a build fails, it reads the log and names the cause with the exact fix, in plain English.
              </p>
            </div>
            <div className="rounded-xl border border-[#D8EDE4] bg-white p-6">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#EAF9F2]">
                <Wand2 className="h-4.5 w-4.5 text-[#07965B]" strokeWidth={2} aria-hidden="true" />
              </div>
              <h3 className="mt-4 text-[15px] font-semibold text-[#0A1017]">Project starter</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[#5B6B66]">
                Describe an idea in one line and get a named project with a description and feature list.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* API docs entry point */}
      <section id="api" className="mx-auto max-w-[1180px] px-5 py-16 sm:px-8">
        <div className="flex flex-col items-start gap-6 rounded-2xl border border-[#E4EFEA] bg-white p-8 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-[#07965B]">API</p>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-[#0A1017]">Need implementation details?</h2>
            <p className="mt-1.5 text-[15px] text-[#5B6B66]">
              Find upload steps, authentication, and endpoints in the docs.
            </p>
          </div>
          <Link
            href={docsPathForSection('quickstart')}
            className="inline-flex items-center gap-2 rounded-lg border border-[#D5E7DF] bg-white px-4 py-2.5 text-sm font-semibold text-[#0A1017] transition-colors hover:border-[#07965B] hover:text-[#07965B]"
          >
            <Code2 className="h-4 w-4" aria-hidden="true" />
            How it works
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="border-t border-[#E4EFEA] bg-white py-16">
        <div className="mx-auto max-w-[1180px] px-5 sm:px-8">
          <div className="mb-10 text-center">
            <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-[#07965B]">Pricing</p>
            <h2 className="mt-2 text-3xl font-bold tracking-tight text-[#0A1017]">Simple, transparent pricing</h2>
            <p className="mt-2 text-[15px] text-[#5B6B66]">Start free. Upgrade whenever you need more resources.</p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {plans.map((plan) => (
              <div
                key={plan.name}
                className={`flex flex-col rounded-xl border p-6 ${
                  plan.highlight
                    ? 'border-[#07965B] bg-[#F2FBF7] ring-1 ring-[#07965B]/15'
                    : 'border-[#E4EFEA] bg-white'
                }`}
              >
                {plan.highlight && (
                  <div className="mb-3 inline-flex w-fit rounded-full bg-[#07965B] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                    Most popular
                  </div>
                )}
                <p className="text-sm font-medium text-[#5B6B66]">{plan.name}</p>
                <p className="mt-1 text-[28px] font-bold tracking-tight text-[#0A1017]">
                  {plan.price}
                  <span className="ml-1 text-sm font-normal text-[#7A8A86]">{plan.period}</span>
                </p>
                <p className="mt-2 text-[13px] leading-relaxed text-[#5B6B66]">{plan.description}</p>
                <ul className="mt-4 flex-1 space-y-2 text-sm text-[#4B5A55]">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-2">
                      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#07965B]" aria-hidden="true" />
                      {feature}
                    </li>
                  ))}
                </ul>
                <div className="mt-6">
                  {plan.key === 'free' ? (
                    canShowAccountActions && (
                      <Link
                        href={isSignedIn ? '/dashboard' : '/login'}
                        className="inline-flex w-full items-center justify-center rounded-lg border border-[#D5E7DF] bg-white px-3 py-2.5 text-sm font-semibold text-[#0A1017] transition-colors hover:border-[#07965B] hover:text-[#07965B]"
                      >
                        {isSignedIn ? 'Open dashboard' : plan.cta}
                      </Link>
                    )
                  ) : (
                    <a
                      href="https://www.afuchat.com"
                      target="_blank"
                      rel="noreferrer"
                      className={`inline-flex w-full items-center justify-center rounded-lg px-3 py-2.5 text-sm font-semibold transition-colors ${
                        plan.highlight
                          ? 'bg-[#07965B] text-white hover:bg-[#067F4D]'
                          : 'border border-[#D5E7DF] bg-white text-[#0A1017] hover:border-[#07965B] hover:text-[#07965B]'
                      }`}
                    >
                      {plan.cta}
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
          <p className="mx-auto mt-6 max-w-2xl text-center text-xs leading-5 text-[#7A8A86]">
            One subscription covers AfuChat, Engagera AI and AfuCloud. Upgrade once in AfuChat with ACoins and the same plan unlocks premium features in every Afu product, including AfuCloud hosting.
          </p>
        </div>
      </section>

      {/* CTA */}
      <section className="px-5 py-16 sm:px-8">
        <div className="relative mx-auto max-w-[1180px] overflow-hidden rounded-2xl bg-[#07965B] px-6 py-12 text-center">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full bg-white/10 blur-2xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-24 -left-10 h-64 w-64 rounded-full bg-[#00A76B]/60 blur-2xl"
          />
          <div className="relative">
            <h2 className="text-3xl font-bold tracking-tight text-white">Ready to start building?</h2>
            <p className="mx-auto mt-3 max-w-md text-[15px] text-white/80">
              Create an account to start storing and delivering images.
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              {canShowAccountActions && (
                <Link
                  href={accountHref}
                  className="inline-flex items-center gap-2 rounded-lg bg-white px-5 py-3 text-sm font-semibold text-[#0A1017] transition-colors hover:bg-white/90"
                >
                  {isSignedIn ? 'Open dashboard' : 'Create free account'}
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              )}
              <Link
                href="/docs"
                className="inline-flex items-center gap-2 rounded-lg border border-white/35 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/10"
              >
                Read the docs
              </Link>
            </div>
          </div>
        </div>
      </section>

      <CompanyFooter isSignedIn={isSignedIn} canShowAccountActions={canShowAccountActions} />
    </div>
  );
}
