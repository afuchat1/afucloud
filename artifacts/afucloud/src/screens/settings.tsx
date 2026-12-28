import { useEffect, useState } from 'react';
import { useLocation } from '@/lib/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '@/components/page-header';
import { HostingPlanSection } from '@/components/hosting-plan-section';
import { EcosystemPlanSection } from '@/components/ecosystem-plan-section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import { useToast } from '@/hooks/use-toast';
import { CreditCard, Copy, ExternalLink, RefreshCw, User, Shield, LogOut, Monitor } from 'lucide-react';
import { formatBytes } from '@/lib/utils';
import { deviceLabel, signInTime } from '@/lib/device-label';
import { clearAuthTokens, dashboardSessionRequest, paidPlanKey, prepareDashboardCsrf, type DashboardUser } from '@/lib/auth-session';
import { customFetch } from '@workspace/api-client-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const RETENTION_PROMO_CODE = 'afucloud25';

type BillingPlan = {
  key: 'free' | 'pro' | 'business';
  name: string;
  description: string;
  monthlyPriceUsd: number;
  limits: {
    projects: number;
    storageContainers: number;
    apiKeys: number;
    maxFileSizeBytes: number;
    storageBytes: number;
  };
};

type EcosystemPlan = {
  key: 'standard' | 'pro' | 'platinum';
  tier: string | null;
  name: string;
  description: string;
  acoinPrice: number;
  durationDays: number;
  afuchatFeatures: string[];
  afucloudFeatures: string[];
  features: string[];
  limits: BillingPlan['limits'];
  products: string[];
};

type EcosystemSubscription = {
  planKey: EcosystemPlan['key'];
  name: string;
  tier: string | null;
  status: string;
  startedAt: string | null;
  expiresAt: string | null;
  source: string;
  covers: string[];
};

type BillingSummary = {
  currentTier: string;
  subscription: null | {
    tierKey: Exclude<BillingPlan['key'], 'free'>;
    status: string;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    manageUrl: string | null;
    checkoutPending: boolean;
  };
  checkoutConfigured: boolean;
  usage: {
    projects: number;
    storageContainers: number;
    apiKeys: number;
    storageBytes: number;
  };
  limits: BillingPlan['limits'];
  plans: BillingPlan[];
  ecosystem: null | {
    products: { key: string; name: string }[];
    plans: EcosystemPlan[];
    subscription: EcosystemSubscription | null;
    upgradeUrl: string;
  };
};

type SignIn = {
  id: string;
  ip: string;
  userAgent: string | null;
  location: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  current: boolean;
};

function billingLimitLabel(plan: { limits: BillingPlan['limits'] }): string[] {
  return [
    `${plan.limits.projects} projects`,
    `${formatBytes(plan.limits.storageBytes)} storage`,
    `${plan.limits.storageContainers} storage containers`,
    `${plan.limits.apiKeys} API keys`,
    `${Math.round(plan.limits.maxFileSizeBytes / 1024 / 1024)} MB max file size`,
  ];
}

function displayBillingStatus(status: string): string {
  if (status.toLowerCase() === 'trialing') return 'Free trial active';
  return status.replaceAll('_', ' ').replace(/\b\w/g, letter => letter.toUpperCase());
}

async function changePassword(currentPassword: string, newPassword: string) {
  return dashboardSessionRequest('me/password', {
    method: 'PATCH',
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

export default function SettingsPage() {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const [offerPlanKey, setOfferPlanKey] = useState<Exclude<BillingPlan['key'], 'free'> | null>(null);
  const [terminateTarget, setTerminateTarget] = useState<SignIn | null>(null);
  const [offerCodeCopied, setOfferCodeCopied] = useState(false);
  const [billingReturnStartedAt] = useState<number | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('billing') === 'return'
      ? Date.now()
      : null;
  });
  const withinBillingReturnWindow = billingReturnStartedAt !== null
    && Date.now() - billingReturnStartedAt < 5 * 60_000;
  const { data: user, isLoading } = useQuery({
    queryKey: ['dashboard-session', 'me'],
    queryFn: () => dashboardSessionRequest<DashboardUser>('me'),
  });
  const signInsQuery = useQuery({
    queryKey: ['dashboard-session', 'sign-ins'],
    queryFn: () => dashboardSessionRequest<{ signIns: SignIn[] }>('sign-ins'),
    retry: false,
  });
  const terminateSignInMutation = useMutation({
    mutationFn: (id: string) =>
      dashboardSessionRequest<{ message: string }>(`sign-ins/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      setTerminateTarget(null);
      await queryClient.invalidateQueries({ queryKey: ['dashboard-session', 'sign-ins'] });
      toast({ title: 'Device signed out', description: 'That device no longer has access to your account.' });
    },
    onError: (error: Error) => toast({
      title: 'Could not sign out device',
      description: error.message,
      variant: 'destructive',
    }),
  });
  const billingQuery = useQuery({
    queryKey: ['billing', 'subscription'],
    queryFn: () => customFetch<BillingSummary>('/api/v1/billing'),
    retry: false,
    refetchOnMount: 'always',
    refetchInterval: query => {
      const summary = query.state.data;
      const checkoutFailed = summary?.subscription?.status === 'checkout_failed';
      return withinBillingReturnWindow
        && !checkoutFailed
        && !['standard', 'pro', 'platinum', 'business'].includes(summary?.currentTier ?? '')
        ? 5_000
        : false;
    },
  });
  useEffect(() => {
    if (!billingQuery.isSuccess || billingQuery.isFetching) return;
    const url = new URL(window.location.href);
    const requestedPlan = paidPlanKey(url.searchParams.get('plan'));
    if (!requestedPlan) return;

    url.searchParams.delete('plan');
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );

    const planIsAvailable = billingQuery.data.plans.some(plan => plan.key === requestedPlan);
    if (
      billingQuery.data.currentTier === 'free'
      && !billingQuery.data.subscription?.checkoutPending
      && billingQuery.data.checkoutConfigured
      && planIsAvailable
    ) {
      setOfferPlanKey(requestedPlan);
    }
  }, [billingQuery.data, billingQuery.isFetching, billingQuery.isSuccess]);
  const waitingForCheckoutVerification = withinBillingReturnWindow
    && billingQuery.data?.subscription?.status !== 'checkout_failed'
    && (
      !billingQuery.data ||
      billingQuery.data.currentTier === 'free' ||
      billingQuery.data.subscription?.checkoutPending === true
    );
  const pendingSubscription = billingQuery.data?.subscription?.checkoutPending
    ? billingQuery.data.subscription
    : null;
  const pendingPlan = pendingSubscription
    ? billingQuery.data?.plans.find((plan: BillingPlan) => plan.key === pendingSubscription.tierKey)
    : null;
  const ecosystem = billingQuery.data?.ecosystem ?? null;
  const ecosystemSubscription = ecosystem?.subscription ?? null;
  const currentPlan = ecosystem?.plans.find(plan => plan.key === billingQuery.data?.currentTier)
    ?? billingQuery.data?.plans.find(plan => plan.key === billingQuery.data?.currentTier);
  const selectedOfferPlan = billingQuery.data?.plans.find((plan: BillingPlan) => plan.key === offerPlanKey);
  const checkoutMutation = useMutation({
    mutationFn: (planKey: Exclude<BillingPlan['key'], 'free'>) =>
      customFetch<{ purchaseUrl: string }>('/api/v1/billing/checkout', {
        method: 'POST',
        body: JSON.stringify({ planKey }),
      }),
    onSuccess: ({ purchaseUrl }) => {
      window.location.assign(purchaseUrl);
    },
    onError: async (error: Error) => {
      await queryClient.invalidateQueries({ queryKey: ['billing', 'subscription'] });
      toast({
        title: 'Could not start checkout',
        description: error.message,
        variant: 'destructive',
      });
    },
  });
  const syncBillingMutation = useMutation({
    mutationFn: () => customFetch<BillingSummary>('/api/v1/billing/sync', { method: 'POST' }),
    onSuccess: summary => {
      queryClient.setQueryData(['billing', 'subscription'], summary);
      toast({ title: 'Subscription status refreshed' });
    },
    onError: (error: Error) => toast({
      title: 'Could not refresh subscription',
      description: error.message,
      variant: 'destructive',
    }),
  });
  const copyRetentionCode = async () => {
    try {
      await navigator.clipboard.writeText(RETENTION_PROMO_CODE);
      setOfferCodeCopied(true);
      toast({ title: 'Offer code copied', description: 'Paste it into the Whop checkout promo-code field.' });
    } catch {
      toast({ title: 'Offer code', description: `Enter ${RETENTION_PROMO_CODE} at Whop checkout.` });
    }
  };
  const startWithRetentionOffer = async () => {
    if (!offerPlanKey) return;
    await copyRetentionCode();
    checkoutMutation.mutate(offerPlanKey);
  };
  const updateMutation = useMutation({
    mutationFn: (data: { name: string; username: string }) => dashboardSessionRequest<DashboardUser>('me/update', {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
    onSuccess: (updatedUser) => {
      queryClient.setQueryData(['dashboard-session', 'me'], updatedUser);
      toast({ title: 'Saved', description: 'Profile updated successfully' });
    },
    onError: (err: Error) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });
  const logoutMutation = useMutation({
    mutationFn: () => dashboardSessionRequest('logout', { method: 'POST' }),
    onSuccess: () => {
      clearAuthTokens();
      void prepareDashboardCsrf();
      queryClient.clear();
      setLocation('/login');
    },
    onError: (error: Error) => {
      toast({
        title: 'Could not sign out',
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');

  // Pre-fill when data loads
  if (user && name === '' && email === '') {
    setName(user.name || '');
    setEmail(user.email || '');
    setUsername(user.username || '');
  }

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    updateMutation.mutate({ name, username });
  };

  const handleLogout = () => {
    logoutMutation.mutate();
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      toast({ title: 'Passwords do not match', variant: 'destructive' });
      return;
    }
    if (newPassword.length < 8) {
      toast({ title: 'Password too short', description: 'Must be at least 8 characters', variant: 'destructive' });
      return;
    }
    setChangingPassword(true);
    try {
      await changePassword(currentPassword, newPassword);
      toast({ title: 'Password changed', description: 'Your password has been updated successfully' });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err: any) {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    } finally {
      setChangingPassword(false);
    }
  };

  return (
    <div className="space-y-8">
      <PageHeader title="Settings" description="Manage your account and preferences" />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-6">
          {/* Subscription */}
          <section className="rounded-lg border border-card-border bg-card p-6 space-y-5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="rounded-lg bg-primary/10 p-2">
                  <CreditCard className="h-4 w-4 text-primary" strokeWidth={2} />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-foreground">Subscription</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">Pay for one product on its own, or take one tier that includes everything.</p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => syncBillingMutation.mutate()}
                disabled={syncBillingMutation.isPending || billingQuery.isLoading}
              >
                <RefreshCw className={`mr-2 h-3.5 w-3.5 ${syncBillingMutation.isPending ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
            </div>

            {billingQuery.isLoading && (
              <p className="text-sm text-muted-foreground">Loading your plan…</p>
            )}
            {billingQuery.isError && (
              <p role="alert" className="rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                Could not load billing details: {(billingQuery.error as Error).message}
              </p>
            )}
            {billingQuery.data && (
              <>
                <div className="rounded-md border border-border bg-muted/30 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-xs text-muted-foreground">
                        {pendingSubscription ? 'Plan being verified' : 'Current plan'}
                      </p>
                      <p className="mt-1 text-lg font-semibold text-foreground">
                        {pendingSubscription
                          ? pendingPlan?.name ?? 'Paid plan'
                          : ecosystemSubscription?.name ?? currentPlan?.name ?? 'Free'}
                      </p>
                    </div>
                    <div className="text-right">
                      {pendingSubscription && (
                        <p className="text-xs font-medium text-muted-foreground">Waiting for Whop confirmation</p>
                      )}
                      {billingQuery.data.subscription && !pendingSubscription && (
                        <p className="text-xs font-medium text-muted-foreground">
                          {displayBillingStatus(billingQuery.data.subscription.status)}
                          {billingQuery.data.subscription.cancelAtPeriodEnd ? ' · cancels at period end' : ''}
                        </p>
                      )}
                      {billingQuery.data.subscription?.currentPeriodEnd && !pendingSubscription && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Current period ends {new Date(billingQuery.data.subscription.currentPeriodEnd).toLocaleDateString()}
                        </p>
                      )}
                      {ecosystemSubscription && !pendingSubscription && (
                        <p className="mt-1 text-xs font-medium text-primary">
                          Covers AfuChat, Engagera AI and AfuCloud
                          {ecosystemSubscription.expiresAt
                            ? ` · active until ${new Date(ecosystemSubscription.expiresAt).toLocaleDateString()}`
                            : ''}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span>{billingQuery.data.usage.projects} projects</span>
                    <span>{billingQuery.data.usage.storageContainers} storage containers</span>
                    <span>{billingQuery.data.usage.apiKeys} API keys</span>
                    <span className={billingQuery.data.usage.storageBytes >= billingQuery.data.limits.storageBytes ? 'font-medium text-destructive' : ''}>
                      {formatBytes(billingQuery.data.usage.storageBytes)} of {formatBytes(billingQuery.data.limits.storageBytes)} storage
                    </span>
                  </div>
                  {(() => {
                    const used = billingQuery.data.usage.storageBytes;
                    const limit = billingQuery.data.limits.storageBytes;
                    const full = used >= limit;
                    const percent = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
                    return (
                      <div className="mt-2">
                        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                          <div
                            className={`h-full rounded-full ${full ? 'bg-destructive' : 'bg-primary'}`}
                            style={{ width: `${percent}%` }}
                          />
                        </div>
                        <p className={`mt-1 text-xs ${full ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>
                          {full
                            ? 'Storage full — uploads are paused on every project until you free space or upgrade.'
                            : `${formatBytes(Math.max(0, limit - used))} left for uploads across all your projects`}
                        </p>
                      </div>
                    );
                  })()}
                  {!pendingSubscription && billingQuery.data.currentTier !== 'free' && currentPlan && (
                    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      {billingLimitLabel(currentPlan).map(limit => <li key={limit}>{limit}</li>)}
                    </ul>
                  )}
                  {billingQuery.data.currentTier !== 'free' && (
                    <a
                      href={billingQuery.data.subscription?.manageUrl || 'https://whop.com/billing'}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                    >
                      Manage or cancel on Whop <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {billingQuery.data.currentTier !== 'free' && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      This is a monthly plan; cancel anytime in Whop. If you start to cancel, Whop will offer 25% off for 3 billing periods, but accepting is optional.
                    </p>
                  )}
                </div>

                {pendingSubscription && (
                  <div role="status" className="flex flex-col gap-3 rounded-md border border-primary/20 bg-primary/5 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm text-foreground">
                      We’re verifying your {pendingPlan?.name ?? 'paid'} membership with Whop. This page will keep checking for up to 5 minutes.
                    </p>
                    {pendingSubscription.status === 'pending_payment' && billingQuery.data.checkoutConfigured && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={checkoutMutation.isPending}
                        onClick={() => checkoutMutation.mutate(pendingSubscription.tierKey)}
                      >
                        {checkoutMutation.isPending ? 'Opening checkout…' : 'Continue checkout'}
                      </Button>
                    )}
                  </div>
                )}
                {waitingForCheckoutVerification && !pendingSubscription && (
                  <p role="status" className="rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-sm text-foreground">
                    We’re checking Whop for your completed purchase or free-trial membership. Paid features turn on as soon as Whop confirms access.
                  </p>
                )}

                {!billingQuery.data.checkoutConfigured && !pendingSubscription && (
                  <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                    Whop checkout is not configured yet. Free plan limits remain available.
                  </p>
                )}

                {!pendingSubscription && !waitingForCheckoutVerification && (
                  <div className="space-y-6">
                    <EcosystemPlanSection ecosystem={ecosystem} />

                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-medium text-foreground">AfuCloud cloud only</p>
                        <p className="text-xs text-muted-foreground">Billed in US dollars through Whop</p>
                      </div>
                      <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
                        API projects, storage and keys, plus AfuChat premium: Pro includes AfuChat Pro, Business includes AfuChat Platinum. Hosting is included at your tier and can also be bought on its own below.
                      </p>
                      <div className="grid gap-3 md:grid-cols-3">
                        {billingQuery.data.plans.map((plan: BillingPlan) => {
                          const isCurrent = billingQuery.data?.currentTier === plan.key;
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
                                {billingLimitLabel(plan).map(feature => (
                                  <li key={feature} className="flex items-center gap-2">
                                    <span className="h-1.5 w-1.5 rounded-full bg-primary/70" aria-hidden="true" />
                                    {feature}
                                  </li>
                                ))}
                                {isPaid && (
                                  <li className="flex items-center gap-2">
                                    <span className="h-1.5 w-1.5 rounded-full bg-primary/70" aria-hidden="true" />
                                    AfuChat {plan.key === 'business' ? 'Platinum' : 'Pro'} premium
                                  </li>
                                )}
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
                                  variant={plan.key === 'pro' ? 'default' : 'outline'}
                                  className="w-full"
                                  disabled={!billingQuery.data?.checkoutConfigured || checkoutMutation.isPending}
                                  onClick={() => setOfferPlanKey(plan.key as Exclude<BillingPlan['key'], 'free'>)}
                                >
                                  {billingQuery.data?.checkoutConfigured ? 'Start 7-day free trial' : 'Checkout unavailable'}
                                </Button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {/* Hosting only: the same hosting plans, bought on their own. */}
                <div className="border-t border-border pt-4">
                  <HostingPlanSection />
                </div>
              </>
            )}
          </section>

          {/* Profile */}
          <section className="rounded-lg border border-card-border bg-card p-6 space-y-5">
            <div className="flex items-center gap-3">
              <div className="rounded-lg bg-primary/10 p-2">
                <User className="h-4 w-4 text-primary" strokeWidth={2} />
              </div>
              <h2 className="text-sm font-semibold text-foreground">Profile</h2>
            </div>
            <form onSubmit={handleSave} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="name">Display Name</Label>
                <Input
                  id="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={isLoading}
                  placeholder="Your name"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="username">Username</Label>
                <Input
                  id="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase())}
                  disabled={isLoading}
                  placeholder="your_username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
                <p className="text-xs text-muted-foreground">
                  Your Afu handle, the same in AfuChat and every other Afu product. New accounts start with a cloud_user_ identifier.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input id="email" value={email} disabled type="email" className="opacity-60 cursor-not-allowed" />
                <p className="text-xs text-muted-foreground">Email cannot be changed at this time.</p>
              </div>
              <Button type="submit" disabled={updateMutation.isPending || isLoading}>
                {updateMutation.isPending ? 'Saving…' : 'Save changes'}
              </Button>
            </form>
          </section>

          {/* Security */}
          <section className="rounded-lg border border-card-border bg-card p-6 space-y-5">
            <div className="flex items-center gap-3">
              <div className="rounded-lg bg-primary/10 p-2">
                <Shield className="h-4 w-4 text-primary" strokeWidth={2} />
              </div>
              <h2 className="text-sm font-semibold text-foreground">Change Password</h2>
            </div>
            <form onSubmit={handleChangePassword} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="currentPassword">Current password</Label>
                <PasswordInput
                  id="currentPassword"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={e => setCurrentPassword(e.target.value)}
                  placeholder="Your current password"
                  required
                  data-testid="input-current-password"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="newPassword">New password</Label>
                <PasswordInput
                  id="newPassword"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={e => setNewPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  required
                  minLength={8}
                  data-testid="input-new-password"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirmPassword">Confirm new password</Label>
                <PasswordInput
                  id="confirmPassword"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={e => setConfirmPassword(e.target.value)}
                  placeholder="Repeat new password"
                  required
                  data-testid="input-confirm-password"
                />
              </div>
              {newPassword && confirmPassword && newPassword !== confirmPassword && (
                <p className="text-xs text-destructive">Passwords do not match</p>
              )}
              <Button
                type="submit"
                disabled={changingPassword || !currentPassword || !newPassword || !confirmPassword}
              >
                {changingPassword ? 'Updating…' : 'Update password'}
              </Button>
            </form>
          </section>

          {/* Recent sign-ins */}
          <section className="rounded-lg border border-card-border bg-card p-6 space-y-5" data-testid="recent-sign-ins">
            <div className="flex items-center gap-3">
              <div className="rounded-lg bg-primary/10 p-2">
                <Monitor className="h-4 w-4 text-primary" strokeWidth={2} />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-foreground">Recent sign-ins</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Addresses and devices AfuCloud has seen on this account.
                </p>
              </div>
            </div>
            {signInsQuery.isLoading && (
              <p className="text-sm text-muted-foreground">Loading sign-ins…</p>
            )}
            {signInsQuery.isError && (
              <p role="alert" className="rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                Could not load sign-ins: {(signInsQuery.error as Error).message}
              </p>
            )}
            {signInsQuery.data?.signIns.length === 0 && (
              <p className="text-sm text-muted-foreground">
                No sign-ins recorded yet. Your next sign-in appears here.
              </p>
            )}
            {(signInsQuery.data?.signIns.length ?? 0) > 0 && (
              <ul className="divide-y divide-border/60">
                {signInsQuery.data?.signIns.map(signIn => (
                  <li
                    key={signIn.id}
                    className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{deviceLabel(signIn.userAgent)}</p>
                      <p className="text-xs text-muted-foreground">
                        {signIn.location || 'Location unavailable'} ·{' '}
                        <span className="font-mono">{signIn.ip}</span>
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <p className="text-xs text-muted-foreground">{signInTime(signIn.lastSeenAt)}</p>
                      {signIn.current ? (
                        <span className="rounded-full border border-border px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                          This device
                        </span>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid="terminate-sign-in"
                          onClick={() => setTerminateTarget(signIn)}
                        >
                          Terminate
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* Account info */}
        <aside className="space-y-4">
          <div className="rounded-lg border border-card-border bg-card p-5 space-y-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Account</h3>
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
                  {user?.name?.[0]?.toUpperCase() || 'U'}
                </div>
                <div>
                  <p className="text-sm font-medium text-foreground">{user?.name || '—'}</p>
                  {user?.username ? (
                    <p className="text-xs font-medium text-primary">@{user.username}</p>
                  ) : null}
                  <p className="text-xs text-muted-foreground">{user?.email || '—'}</p>
                </div>
              </div>
            </div>
          </div>
          <div className="rounded-lg border border-card-border bg-card p-5 space-y-4">
            <div className="flex items-center gap-3">
              <div className="rounded-lg bg-primary/10 p-2">
                <LogOut className="h-4 w-4 text-primary" strokeWidth={2} />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Sign out</h3>
                <p className="text-xs text-muted-foreground">Sign out of your AfuCloud account on this device.</p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={handleLogout}
              disabled={logoutMutation.isPending}
              className="w-full"
            >
              <LogOut className="mr-2 h-4 w-4" />
              {logoutMutation.isPending ? 'Signing out…' : 'Sign out'}
            </Button>
          </div>
                    <div className="rounded-lg border border-card-border bg-card p-5 space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Security Tips</h3>
            <ul className="space-y-1.5 text-xs text-muted-foreground">
              <li>• Use a strong, unique password</li>
              <li>• Never share your API keys</li>
              <li>• Rotate keys regularly</li>
              <li>• Use scoped keys per service</li>
            </ul>
          </div>
        </aside>
      </div>
      <Dialog
        open={!!offerPlanKey}
        onOpenChange={open => {
          if (!open && !checkoutMutation.isPending) {
            setOfferPlanKey(null);
            setOfferCodeCopied(false);
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {selectedOfferPlan ? `Try ${selectedOfferPlan.name} free for 7 days` : 'Choose a plan'}
            </DialogTitle>
          </DialogHeader>
          {selectedOfferPlan && (
            <div className="space-y-5">
              <p className="text-sm text-muted-foreground">
                Today is $0. After the 7-day trial, the plan is ${selectedOfferPlan.monthlyPriceUsd}/month. Cancel anytime in Whop; cancel before the trial ends to avoid the first charge.
              </p>
              <div className="rounded-lg border border-border bg-muted/30 p-4">
                <p className="text-sm font-semibold text-foreground">Or save 25% on your first 3 paid months</p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Eligible new customers can use this one-time code. After the three discounted billing periods, the regular monthly price resumes.
                </p>
                <div className="mt-3 flex items-center justify-between gap-3">
                  <code className="rounded bg-background px-2 py-1 text-sm font-semibold">{RETENTION_PROMO_CODE}</code>
                  <Button type="button" variant="outline" size="sm" onClick={() => void copyRetentionCode()}>
                    <Copy className="mr-2 h-3.5 w-3.5" />
                    {offerCodeCopied ? 'Copied' : 'Copy code'}
                  </Button>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">Enter the code in the Whop checkout. Whop confirms eligibility.</p>
              </div>
              <p className="text-xs text-muted-foreground">
                Using the offer does not lock you in. You can cancel the monthly plan anytime from your Whop membership settings.
              </p>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setOfferPlanKey(null)}
                  disabled={checkoutMutation.isPending}
                >
                  Not now
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void startWithRetentionOffer()}
                  disabled={checkoutMutation.isPending}
                >
                  {checkoutMutation.isPending && checkoutMutation.variables === offerPlanKey
                    ? 'Opening checkout…'
                    : 'Continue with 25% offer'}
                </Button>
                <Button
                  type="button"
                  onClick={() => offerPlanKey && checkoutMutation.mutate(offerPlanKey)}
                  disabled={checkoutMutation.isPending}
                >
                  {checkoutMutation.isPending && checkoutMutation.variables === offerPlanKey
                    ? 'Opening checkout…'
                    : 'Start 7-day trial'}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!terminateTarget}
        onOpenChange={open => {
          if (!open && !terminateSignInMutation.isPending) setTerminateTarget(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Sign out this device?</DialogTitle>
          </DialogHeader>
          {terminateTarget && (
            <div className="space-y-5">
              <p className="text-sm text-muted-foreground">
                {deviceLabel(terminateTarget.userAgent)} at{' '}
                <span className="font-mono">{terminateTarget.ip}</span>
                {terminateTarget.location ? ` (${terminateTarget.location})` : ''} loses access to this account right away.
                Your other devices, including this one, stay signed in.
              </p>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setTerminateTarget(null)}
                  disabled={terminateSignInMutation.isPending}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  data-testid="confirm-terminate-sign-in"
                  onClick={() => terminateTarget && terminateSignInMutation.mutate(terminateTarget.id)}
                  disabled={terminateSignInMutation.isPending}
                >
                  {terminateSignInMutation.isPending ? 'Signing out…' : 'Sign out device'}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
