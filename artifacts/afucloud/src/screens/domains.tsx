import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight, Check, CheckCircle2, CircleAlert, Globe2, LoaderCircle, Search, Settings2, ShoppingCart, Trash2,
} from 'lucide-react';
import { CloudflareResultToast } from '@/components/cloudflare-result';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { API_BASE } from '@/lib/api-base';
import { dashboardSessionRequest, type DashboardUser } from '@/lib/auth-session';
import { dashboardSessionQueryKey } from '@/hooks/use-dashboard-session-visibility';
import {
  emptyCartRegistrant, domainOrderStatusLabel, formatMoney, missingRegistrantFields, saveCartRegistrant,
  type CartRegistrant,
} from '@/lib/domain-cart';
import { Link } from '@/lib/navigation';
import { formatDate } from '@/lib/utils';
import { customFetchResponse, type DomainRegistrationSearchResponse } from '@workspace/api-client-react';

type SearchResult = DomainRegistrationSearchResponse['results'][number];

type CartItem = {
  domainName: string;
  retailPrice: number;
  currency: string;
};

type DomainOrder = {
  id: string;
  domainName: string;
  status: string;
  registrationYears: number;
  purchaseUrl: string | null;
  currency: string;
  retailPrice: number;
  registeredAt: string | null;
  expiresAt: string | null;
  createdAt: string;
};

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await customFetchResponse(`${API_BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    // A missing or failing route means the registrar API is not reachable here,
    // not that the person typed something wrong.
    if (response.status === 404 || response.status >= 500) {
      throw new Error('Domain purchasing is temporarily unavailable. Try again in a moment.');
    }
    throw new Error(body.error || `Request failed (${response.status})`);
  }
  return body as T;
}

/** True when AfuCloud can actually sell this result. */
function buyable(result: SearchResult) {
  return result.availabilityStatus === 'available' &&
    result.registrable &&
    result.tier.toLowerCase() !== 'premium' &&
    result.currency.toUpperCase() === 'USD' &&
    typeof result.retailPrice === 'number';
}

function availabilityLabel(result: SearchResult) {
  if (buyable(result)) return 'Available';
  if (result.availabilityStatus === 'taken') return 'Taken';
  if (result.availabilityStatus === 'unknown') return 'Check again';
  return 'Unavailable';
}

export default function DomainsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [registrant, setRegistrant] = useState<CartRegistrant>(emptyCartRegistrant);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState('');

  const ordersQuery = useQuery<DomainOrder[]>({
    queryKey: ['domain-registration-orders'],
    queryFn: () => jsonFetch<DomainOrder[]>('/v1/domains/registrations/orders'),
  });

  // Registrant details come from the signed-in profile, so a cart only needs a
  // confirmation instead of a full form.
  const profileQuery = useQuery<DashboardUser>({
    queryKey: dashboardSessionQueryKey,
    queryFn: () => dashboardSessionRequest<DashboardUser>('me'),
    staleTime: 0,
    retry: false,
  });

  useEffect(() => {
    const profile = profileQuery.data;
    if (!profile) return;
    setRegistrant(current => {
      if (Object.values(current).some(value => value)) return current;
      return {
        email: profile.email || '',
        name: profile.name || '',
        phone: profile.phone || '',
        organization: profile.company || '',
        street: profile.address?.street || '',
        city: profile.address?.city || '',
        state: profile.address?.state || '',
        postalCode: profile.address?.postalCode || '',
        countryCode: profile.address?.countryCode || '',
      };
    });
  }, [profileQuery.data]);

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    const query = term.trim();
    if (!query) return;
    setBusy(true);
    setError('');
    setResults([]);
    try {
      const response = await jsonFetch<DomainRegistrationSearchResponse>(
        `/v1/domains/registrations/search?q=${encodeURIComponent(query)}`,
      );
      const next = Array.isArray(response.results) ? response.results : [];
      setResults(next);
      if (!next.length) setError('No matching domains were returned. Try another name.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Domain search is temporarily unavailable.');
    } finally {
      setBusy(false);
    }
  };

  const inCart = (domainName: string) => cart.some(item => item.domainName === domainName);

  const toggleCart = (result: SearchResult) => {
    setError('');
    setCart(current => current.some(item => item.domainName === result.domainName)
      ? current.filter(item => item.domainName !== result.domainName)
      : [...current, {
        domainName: result.domainName,
        retailPrice: Number(result.retailPrice),
        currency: result.currency.toUpperCase(),
      }]);
  };

  const cartTotal = Math.round(cart.reduce((total, item) => total + item.retailPrice, 0) * 100) / 100;
  const orders = ordersQuery.data ?? [];
  // The purchase files the signed-in account's details, so the dialog shows them
  // and only asks for whatever the profile is still missing.
  const registrantMissing = missingRegistrantFields(registrant);
  const missingKeys = new Set(registrantMissing.map(field => field.key));

  const setContact = (key: keyof CartRegistrant, value: string) => {
    setRegistrant(current => ({ ...current, [key]: key === 'countryCode' ? value.toUpperCase() : value }));
  };

  /** Keeps the profile in step with the registrant form. Never blocks checkout. */
  const persistRegistrantToProfile = async (person: CartRegistrant) => {
    try {
      await dashboardSessionRequest('me/update', {
        method: 'PATCH',
        body: JSON.stringify({
          name: person.name,
          phone: person.phone,
          company: person.organization,
          address: {
            street: person.street,
            city: person.city,
            state: person.state,
            postalCode: person.postalCode,
            countryCode: person.countryCode,
          },
        }),
      });
      await queryClient.invalidateQueries({ queryKey: dashboardSessionQueryKey });
    } catch {
      // The profile is a convenience copy; the order already has the details.
    }
  };

  const startCartCheckout = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!cart.length || !acceptedTerms) return;
    setCheckoutBusy(true);
    setCheckoutError('');
    try {
      // Any detail filled in here has to reach the profile first: the order files
      // the account's own registrant details, not the request body.
      await persistRegistrantToProfile(registrant);
      const response = await jsonFetch<{ groupId: string; purchaseUrl: string }>(
        '/v1/domains/registrations/cart-checkout',
        {
          method: 'POST',
          body: JSON.stringify({
            domains: cart.map(item => item.domainName),
            registrationYears: 1,
            registrant,
            contactExtensions: {},
          }),
        },
      );
      const saved = saveCartRegistrant(response.groupId, registrant);
      void queryClient.invalidateQueries({ queryKey: ['domain-registration-orders'] });
      if (!saved) {
        toast({
          title: 'Keep this page open during checkout',
          description: 'Your browser could not retain the registrant details. Return to this tab after payment to finish the registrations.',
          variant: 'destructive',
        });
        setCheckoutBusy(false);
        return;
      }
      window.location.assign(response.purchaseUrl);
    } catch (caught) {
      setCheckoutError(caught instanceof Error ? caught.message : 'Could not start checkout.');
      setCheckoutBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <CloudflareResultToast />

      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary sm:h-14 sm:w-14">
          <Globe2 className="h-6 w-6 sm:h-8 sm:w-8" />
        </span>
        <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Domains</h2>
        <Link
          href="/domains/manage"
          className="ml-auto inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-border px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Settings2 className="h-4 w-4" />
          Manage
        </Link>
      </div>

      <form
        onSubmit={search}
        className="search-card-glow relative flex flex-col gap-2 rounded-2xl border border-primary/20 bg-card p-2 shadow-sm sm:flex-row sm:items-center sm:rounded-full sm:pl-5"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 px-3 sm:px-0">
          <Search className="h-5 w-5 shrink-0 text-muted-foreground" />
          <Input
            value={term}
            onChange={event => setTerm(event.target.value)}
            placeholder="Search for a domain name…"
            aria-label="Domain name to search"
            data-testid="input-domain-search"
            maxLength={253}
            className="h-11 flex-1 border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0"
          />
        </div>
        <Button
          type="submit"
          disabled={busy}
          className="h-11 shrink-0 rounded-full px-6 text-base font-semibold"
          data-testid="button-search-domains"
        >
          {busy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : null}
          Search
        </Button>
      </form>

      {error && (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      )}

      <section className="overflow-hidden rounded-2xl border border-card-border bg-card">
        <div className="hidden grid-cols-[2fr_1fr_1.2fr_1fr] items-center border-b border-border px-5 py-3 text-sm font-semibold text-muted-foreground sm:grid">
          <span>Domain</span>
          <span>Status</span>
          <span>Price (per year)</span>
          <span className="text-right">Action</span>
        </div>

        {results.length === 0 && (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">
            {busy ? 'Checking availability…' : 'Search a name above to see live availability and prices.'}
          </p>
        )}

        {results.map(result => {
          const purchasable = buyable(result);
          const added = inCart(result.domainName);
          return (
            <div
              key={result.domainName}
              data-testid={`result-domain-${result.domainName}`}
              className="grid gap-3 border-b border-border px-5 py-4 last:border-0 sm:grid-cols-[2fr_1fr_1.2fr_1fr] sm:items-center sm:gap-0"
            >
              <div className="flex min-w-0 items-center justify-between gap-2 sm:block">
                <span className="truncate font-semibold tracking-tight">{result.domainName}</span>
                <span className="sm:hidden">
                  <StatusBadge result={result} />
                </span>
              </div>

              <span className="hidden sm:block">
                <StatusBadge result={result} />
              </span>

              <div>
                {purchasable ? (
                  <p className="text-sm">
                    <span className="text-base font-semibold">{formatMoney(result.retailPrice, result.currency)}</span>
                    <span className="ml-1 text-muted-foreground">/ year</span>
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {result.reason || (result.availabilityStatus === 'taken'
                      ? 'Already registered'
                      : 'Not available through AfuCloud')}
                  </p>
                )}
              </div>

              <div className="sm:flex sm:justify-end">
                {purchasable ? (
                  <button
                    type="button"
                    onClick={() => toggleCart(result)}
                    data-testid={`button-cart-domain-${result.domainName}`}
                    className={`inline-flex h-10 w-full items-center justify-center gap-2 rounded-full px-4 text-sm font-semibold transition sm:w-auto ${
                      added
                        ? 'bg-foreground text-background hover:bg-foreground/90'
                        : 'bg-primary text-primary-foreground hover:bg-primary/90'
                    }`}
                  >
                    {added ? <Check className="h-4 w-4" /> : <ShoppingCart className="h-4 w-4" />}
                    {added ? 'Added to Cart' : 'Add to Cart'}
                  </button>
                ) : (
                  <span className="inline-flex h-10 items-center justify-center rounded-full bg-muted px-4 text-xs font-medium text-muted-foreground">
                    {availabilityLabel(result)}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </section>

      {cart.length > 0 && (
        <section
          data-testid="domain-cart-summary"
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-primary/20 bg-card p-4 sm:p-5"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <ShoppingCart className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="font-semibold">Shopping Cart</p>
              <p className="text-xs text-muted-foreground">
                {cart.length} domain{cart.length === 1 ? '' : 's'} selected
              </p>
            </div>
          </div>

          <div className="flex w-full flex-wrap items-center justify-between gap-3 sm:w-auto sm:justify-end">
            <div className="flex items-center gap-2">
              <span className="text-xl font-bold text-primary" data-testid="text-cart-total">
                {formatMoney(cartTotal, 'USD')}
              </span>
              {cart.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setCart([])}
                  className="text-muted-foreground"
                  aria-label="Empty cart"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
            <Button
              type="button"
              disabled={cart.length === 0}
              onClick={() => {
                setCheckoutError('');
                setAcceptedTerms(false);
                setCheckoutOpen(true);
              }}
              data-testid="button-continue-to-cart-checkout"
              className="h-11 rounded-xl px-5 font-semibold"
            >
              Continue to Checkout
              <ArrowRight className="ml-2 h-4 w-4" />
            </Button>
          </div>
        </section>
      )}

      {cart.length > 0 && (
        <div className="rounded-2xl border border-card-border bg-card p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">In your cart</p>
          <ul className="mt-2 divide-y divide-border">
            {cart.map(item => (
              <li key={item.domainName} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="truncate">{item.domainName}</span>
                <span className="flex items-center gap-3">
                  <span className="text-muted-foreground">{formatMoney(item.retailPrice, item.currency)}</span>
                  <button
                    type="button"
                    onClick={() => setCart(current => current.filter(entry => entry.domainName !== item.domainName))}
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={`Remove ${item.domainName} from the cart`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {orders.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-card-border bg-card">
          <div className="border-b border-border px-5 py-4">
            <h3 className="font-semibold">Your domain orders</h3>
            <p className="mt-1 text-xs text-muted-foreground">Dates appear once the registrar confirms them.</p>
          </div>
          <div className="divide-y divide-border">
            {orders.map(order => (
              <div key={order.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="break-all font-medium">{order.domainName}</p>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                      {domainOrderStatusLabel(order.status)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Ordered {formatDate(order.createdAt)} · {order.registrationYears} year{order.registrationYears === 1 ? '' : 's'} ·{' '}
                    {formatMoney(order.retailPrice, order.currency)}
                    {order.expiresAt ? ` · Renews by ${formatDate(order.expiresAt)}` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {order.purchaseUrl && order.status === 'pending_payment' && (
                    <a
                      href={order.purchaseUrl}
                      className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                    >
                      Finish payment
                      <ArrowRight className="h-3.5 w-3.5" />
                    </a>
                  )}
                  <Link
                    href={`/domains/register?registrationOrder=${encodeURIComponent(order.id)}`}
                    className="inline-flex h-9 items-center rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-accent"
                  >
                    View order
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <Dialog open={checkoutOpen} onOpenChange={setCheckoutOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Confirm your account details</DialogTitle>
            <DialogDescription>
              These legal details are filed with the registrar for every domain in your cart. They are the details on
              your AfuCloud account.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={startCartCheckout} className="space-y-4">
            <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
              <p className="font-medium">
                {cart.length} domain{cart.length === 1 ? '' : 's'} · {formatMoney(cartTotal, 'USD')}
              </p>
              <p className="mt-1 break-all text-xs text-muted-foreground">
                {cart.map(item => item.domainName).join(', ')}
              </p>
            </div>

            {profileQuery.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading your account details…</p>
            ) : (
              <>
                <div
                  data-testid="cart-registrant-summary"
                  className="space-y-1 rounded-lg border border-border px-3 py-2 text-sm"
                >
                  {!missingKeys.has('name') && <p className="font-medium">{registrant.name}</p>}
                  {!missingKeys.has('email') && (
                    <p className="break-all text-xs text-muted-foreground">{registrant.email}</p>
                  )}
                  {!missingKeys.has('phone') && <p className="text-xs text-muted-foreground">{registrant.phone}</p>}
                  {registrant.organization && (
                    <p className="text-xs text-muted-foreground">{registrant.organization}</p>
                  )}
                  {!missingKeys.has('street') && !missingKeys.has('city') &&
                    !missingKeys.has('postalCode') && !missingKeys.has('countryCode') && (
                    <p className="text-xs text-muted-foreground">
                      {[
                        registrant.street,
                        registrant.city,
                        registrant.state,
                        registrant.postalCode,
                        registrant.countryCode,
                      ].filter(Boolean).join(', ')}
                    </p>
                  )}
                </div>

                {registrantMissing.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">
                      Your account is missing some of the legal details the registrar needs. Add them once — they are
                      saved to your profile and reused for every purchase.
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {registrantMissing.map(field => (
                        <div key={field.key} className={field.key === 'street' ? 'sm:col-span-2' : undefined}>
                          <Label htmlFor={`cart-${field.key}`}>{field.label}</Label>
                          <Input
                            id={`cart-${field.key}`}
                            type={field.type ?? 'text'}
                            value={registrant[field.key]}
                            onChange={event => setContact(field.key, event.target.value)}
                            placeholder={field.placeholder}
                            maxLength={120}
                            className="mt-1"
                            required
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}

            <label className="flex items-start gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={acceptedTerms}
                onChange={event => setAcceptedTerms(event.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                data-testid="checkbox-cart-terms"
              />
              <span>
                I am the legal registrant and understand completed registrations are non-refundable. AfuCloud renewal
                checkout is not available yet.
              </span>
            </label>

            {checkoutError && (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                {checkoutError}
              </p>
            )}

            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setCheckoutOpen(false)} disabled={checkoutBusy}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={!acceptedTerms || checkoutBusy || profileQuery.isLoading}
                data-testid="button-pay-domain-cart"
              >
                {checkoutBusy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : null}
                Pay {formatMoney(cartTotal, 'USD')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function StatusBadge({ result }: { result: SearchResult }) {
  const available = buyable(result);
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium ${
        available
          ? 'bg-primary/10 text-primary'
          : 'bg-muted text-muted-foreground'
      }`}
    >
      {available
        ? <CheckCircle2 className="h-3.5 w-3.5" />
        : <CircleAlert className="h-3.5 w-3.5" />}
      {availabilityLabel(result)}
    </span>
  );
}
