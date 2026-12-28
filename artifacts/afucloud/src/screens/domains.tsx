import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check, CheckCircle2, CircleAlert, Globe2, LoaderCircle, Search, Settings2, ShoppingCart,
} from 'lucide-react';
import { CloudflareResultToast } from '@/components/cloudflare-result';
import { useDomainCart } from '@/components/domain-cart-context';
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
import { DomainTermSelect } from '@/components/domain-term-select';
import {
  emptyCartRegistrant, domainOrderStatusLabel, formatMoney, missingRegistrantFields,
  rememberCountryCode, rememberedCountryCode,
  saveCartRegistrant, withoutCartDomains,
  type CartRegistrant, type RegistrantField,
} from '@/lib/domain-cart';
import { formatRegistrantPhone, phoneForInput, withCountryCallingCode } from '@/lib/phone';
import { CountrySelect } from '@/components/country-select';
import { DomainReservedPanel } from '@/components/domain-reserved-panel';
import { Link } from '@/lib/navigation';
import { formatDate } from '@/lib/utils';
import { customFetchResponse, type DomainRegistrationSearchResponse } from '@workspace/api-client-react';

type SearchResult = DomainRegistrationSearchResponse['results'][number];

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

/**
 * The registrar charges less for some extensions in the first year than on
 * renewal. When it does, show how much the first year saves.
 */
function firstYearDiscount(result: SearchResult) {
  const firstYear = result.retailPrice;
  const renewal = result.renewalRetailPrice;
  if (typeof firstYear !== 'number' || typeof renewal !== 'number' || renewal <= 0) return null;
  if (firstYear >= renewal) return null;
  const percent = Math.round((1 - firstYear / renewal) * 100);
  return percent > 0 ? percent : null;
}

/**
 * The most popular extensions AfuCloud sells, shown under the search bar so the
 * person can see what is on offer without searching first.
 */
const POPULAR_EXTENSIONS = [
  'com', 'net', 'org', 'io', 'co', 'dev', 'app', 'site', 'online', 'store', 'cloud', 'tech',
] as const;

export default function DomainsPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [term, setTerm] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The cart is shared with the sidebar and survives a refresh: it is restored
  // from the last visit and only changes when the person edits it.
  const {
    items: cart, setItems: setCart, total: cartTotal, years, setYears,
    setOpen: setCartOpen, checkoutRequest,
  } = useDomainCart();
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  // The fields the form shows are fixed when it opens. They are not recomputed
  // from the current values, or a field would vanish after its first letter.
  const [formFields, setFormFields] = useState<RegistrantField[]>([]);
  const [registrant, setRegistrant] = useState<CartRegistrant>(emptyCartRegistrant);
  const registrantRef = useRef(registrant);
  registrantRef.current = registrant;
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState('');
  const [discarding, setDiscarding] = useState(false);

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
      // A profile can hold the country as a name ("UGANDA"), which is reduced
      // to the two-letter code the registrar wants; otherwise the code used on
      // the last purchase is reused.
      const countryCode = (profile.address?.countryCode || '').replace(/[^a-z]/gi, '').slice(0, 2).toUpperCase() ||
        rememberedCountryCode();
      return {
        email: profile.email || '',
        name: profile.name || '',
        // The field shows the calling code and the digits with no dot, so the
        // number can still be corrected without the caret jumping about.
        phone: phoneForInput(profile.phone || '', countryCode),
        organization: profile.company || '',
        street: profile.address?.street || '',
        city: profile.address?.city || '',
        state: profile.address?.state || '',
        postalCode: profile.address?.postalCode || '',
        countryCode,
      };
    });
  }, [profileQuery.data]);

  const runSearch = async (rawQuery: string) => {
    // Any extension is dropped before searching: the results come back for the
    // name across every extension AfuCloud offers, never tied to the one picked.
    const query = rawQuery.trim().toLowerCase().replace(/\.[a-z0-9-]+$/, '');
    if (!query) return;
    setTerm(query);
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

  const search = (event: React.FormEvent) => {
    event.preventDefault();
    void runSearch(term);
  };

  // The extension chips double as a shortcut: a typed name is searched straight
  // away, otherwise the field is just focused to start typing.
  const pickExtension = (extension: string) => {
    const keyword = term.trim().toLowerCase().replace(/\.[a-z0-9-]+$/, '');
    if (!keyword) {
      searchInputRef.current?.focus();
      return;
    }
    void runSearch(`${keyword}.${extension}`);
  };

  const inCart = (domainName: string) => cart.some(item => item.domainName === domainName);

  const toggleCart = (result: SearchResult) => {
    setError('');
    if (inCart(result.domainName)) {
      setCart(current => current.filter(item => item.domainName !== result.domainName));
      return;
    }
    setCart(current => [...current, {
      domainName: result.domainName,
      retailPrice: Number(result.retailPrice),
      renewalRetailPrice: typeof result.renewalRetailPrice === 'number' ? result.renewalRetailPrice : null,
      currency: result.currency.toUpperCase(),
    }]);
    // Show what was just added straight away, over the results list.
    setCartOpen(true);
  };

  const orders = ordersQuery.data ?? [];
  // Unpaid checkouts are reservations, so they get their own list with a payment
  // link instead of being buried among completed orders.
  const reservedOrders = orders.filter(
    order => order.status === 'pending_payment' || order.status === 'creating_checkout',
  );
  const pastOrders = orders.filter(
    order => order.status !== 'pending_payment' && order.status !== 'creating_checkout',
  );
  // A cart whose domains are already reserved has a payment link waiting, so the
  // cart offers that link instead of failing with "already waiting for payment".
  const reservedCheckoutUrl = cart.length > 0 &&
    cart.every(item => reservedOrders.some(order => order.domainName === item.domainName && order.purchaseUrl))
    ? reservedOrders.find(order => order.purchaseUrl && cart.some(item => item.domainName === order.domainName))
      ?.purchaseUrl ?? null
    : null;

  // Discarding releases the domain, so the person can clear a reservation they
  // no longer want instead of waiting for it to expire.
  const discardReservations = async (orderId?: string) => {
    setDiscarding(true);
    const discarded = orderId ? orders.filter(order => order.id === orderId) : reservedOrders;
    try {
      await jsonFetch(
        orderId
          ? `/v1/domains/registrations/orders/${orderId}`
          : '/v1/domains/registrations/orders',
        { method: 'DELETE' },
      );
      await queryClient.invalidateQueries({ queryKey: ['domain-registration-orders'] });
      // The abandoned domain leaves the cart with its reservation, so the person
      // is not offered a checkout for a name they just released.
      setCart(current => withoutCartDomains(current, discarded.map(order => order.domainName)));
      toast({
        title: orderId ? 'Reservation discarded' : 'Reservations discarded',
        description: 'The domain is available to anyone again.',
      });
    } catch (caught) {
      toast({
        title: 'Could not discard the reservation',
        description: caught instanceof Error ? caught.message : 'Try again in a moment.',
        variant: 'destructive',
      });
    } finally {
      setDiscarding(false);
    }
  };

  // "Continue to checkout" in the shared cart asks this page to open its form.
  useEffect(() => {
    if (checkoutRequest === 0) return;
    setCheckoutError('');
    setAcceptedTerms(false);
    // A field stays in the form for the rest of the session once it has been
    // asked for, so a value already typed can still be corrected before paying.
    setFormFields(current => {
      const merged = [...current];
      for (const field of missingRegistrantFields(registrantRef.current)) {
        if (!merged.some(item => item.key === field.key)) merged.push(field);
      }
      return merged;
    });
    setCheckoutOpen(true);
  }, [checkoutRequest]);

  // The purchase files the signed-in account's details, so the dialog shows them
  // and only asks for whatever the profile is still missing.
  const registrantMissing = missingRegistrantFields(registrant);
  // The country is chosen from a list whenever it, or the phone it prefixes, is asked for.
  const showsCountry = formFields.some(field => field.key === 'countryCode');
  // A value appears in the summary only while the form is not asking for it.
  const missingKeys = new Set([
    ...registrantMissing.map(field => field.key),
    ...formFields.map(field => field.key),
  ]);
  // The registrar cannot file a registration without these, so payment waits.
  const contactComplete = registrantMissing.length === 0;

  const setContact = (key: keyof CartRegistrant, value: string) => {
    if (key === 'countryCode') rememberCountryCode(value.toUpperCase());
    setRegistrant(current => {
      if (key === 'countryCode') return { ...current, countryCode: value.toUpperCase() };
      // The field keeps exactly what was typed; the dot the registrar wants is
      // added when the number is sent on, so the caret never moves.
      if (key === 'phone') return { ...current, phone: value.replace(/\./g, '') };
      return { ...current, [key]: value };
    });
  };

  /** Picking a country sets the calling code in front of the phone number. */
  const chooseCountry = (countryCode: string) => {
    if (countryCode) rememberCountryCode(countryCode);
    setRegistrant(current => ({
      ...current,
      countryCode,
      phone: withCountryCallingCode(current.phone, countryCode, current.countryCode),
    }));
  };

  /** The registrant in the dotted form the registrar stores and validates. */
  const registrarRegistrant = (person: CartRegistrant): CartRegistrant => ({
    ...person,
    phone: formatRegistrantPhone(person.phone, person.countryCode),
  });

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
    if (reservedCheckoutUrl) {
      window.location.assign(reservedCheckoutUrl);
      return;
    }
    if (missingRegistrantFields(registrant).length > 0) {
      setCheckoutError('Fill in the contact details the registrar needs before paying.');
      return;
    }
    setCheckoutBusy(true);
    setCheckoutError('');
    const forRegistrar = registrarRegistrant(registrant);
    try {
      // Any detail filled in here has to reach the profile first: the order files
      // the account's own registrant details, not the request body.
      await persistRegistrantToProfile(forRegistrar);
      const response = await jsonFetch<{ groupId: string; purchaseUrl: string }>(
        '/v1/domains/registrations/cart-checkout',
        {
          method: 'POST',
          body: JSON.stringify({
            domains: cart.map(item => item.domainName),
            registrationYears: years,
            registrant: forRegistrar,
            contactExtensions: {},
          }),
        },
      );
      const saved = saveCartRegistrant(response.groupId, forRegistrar);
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
            ref={searchInputRef}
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

      <div
        className="-mt-3 flex flex-wrap items-center gap-2"
        data-testid="list-popular-extensions"
      >
        <span className="text-xs font-medium text-muted-foreground">Extensions we offer</span>
        {POPULAR_EXTENSIONS.map(extension => (
          <button
            key={extension}
            type="button"
            onClick={() => pickExtension(extension)}
            disabled={busy}
            data-testid={`button-extension-${extension}`}
            className="inline-flex h-8 items-center rounded-full border border-border bg-card px-3 text-xs font-semibold text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/10 hover:text-primary disabled:opacity-50"
          >
            .{extension}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      )}

      <DomainReservedPanel
        orders={reservedOrders}
        onDiscard={orderId => discardReservations(orderId)}
        onDiscardAll={() => discardReservations()}
        busy={discarding}
      />

      <section className="overflow-hidden rounded-2xl border border-card-border bg-card">
        {results.length === 0 && (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">
            {busy ? 'Checking availability…' : 'Search a name above to see live availability and prices.'}
          </p>
        )}

        {results.map(result => {
          const purchasable = buyable(result);
          const added = inCart(result.domainName);
          const discount = purchasable ? firstYearDiscount(result) : null;
          const renewal = purchasable && typeof result.renewalRetailPrice === 'number'
            ? result.renewalRetailPrice
            : null;
          return (
            <div
              key={result.domainName}
              data-testid={`result-domain-${result.domainName}`}
              className="flex items-center gap-3 border-b border-border px-4 py-3.5 last:border-0 sm:px-5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <p className="truncate text-sm font-semibold tracking-tight sm:text-base">{result.domainName}</p>
                  {discount !== null && (
                    <span
                      className="inline-flex shrink-0 items-center rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary"
                      data-testid={`badge-discount-${result.domainName}`}
                    >
                      {discount}% off
                    </span>
                  )}
                </div>

                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  {purchasable ? (
                    <>
                      <span className="font-semibold text-foreground">
                        {formatMoney(result.retailPrice, result.currency)}
                        <span className="font-normal text-muted-foreground"> first year</span>
                      </span>
                      {renewal !== null && (
                        <span className="text-muted-foreground" data-testid={`text-renewal-${result.domainName}`}>
                          · renews at {formatMoney(renewal, result.currency)}/yr
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      <StatusBadge result={result} />
                      <span className="text-muted-foreground">
                        {result.availabilityStatus === 'taken'
                          ? 'Already registered — search another name'
                          : result.reason || 'Not available through AfuCloud'}
                      </span>
                    </>
                  )}
                </div>
              </div>

              {purchasable && (
                <button
                  type="button"
                  onClick={() => toggleCart(result)}
                  data-testid={`button-cart-domain-${result.domainName}`}
                  aria-pressed={added}
                  className={`inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-sm font-semibold transition sm:px-4 ${
                    added
                      ? 'bg-muted text-foreground hover:bg-muted/80'
                      : 'bg-primary text-primary-foreground hover:bg-primary/90'
                  }`}
                >
                  {added ? <Check className="h-4 w-4" /> : <ShoppingCart className="h-4 w-4" />}
                  {added ? 'Added' : 'Add'}
                </button>
              )}
            </div>
          );
        })}
      </section>

      {pastOrders.length > 0 && (
        <section className="overflow-hidden rounded-xl border border-card-border bg-card">
          <div className="border-b border-border px-5 py-4">
            <h3 className="font-semibold">Your domain orders</h3>
            <p className="mt-1 text-xs text-muted-foreground">Dates appear once the registrar confirms them.</p>
          </div>
          <div className="divide-y divide-border">
            {pastOrders.map(order => (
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
                  <Link
                    href={`/domains/register?registrationOrder=${encodeURIComponent(order.id)}`}
                    className="inline-flex h-9 items-center rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-accent"
                  >
                    View order
                  </Link>
                  {order.status === 'cancelled' && (
                    <Link
                      href={`/domains/register?domainName=${encodeURIComponent(order.domainName)}`}
                      data-testid={`link-buy-again-${order.domainName}`}
                      className="inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                    >
                      Buy again
                    </Link>
                  )}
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
              <p className="mt-1 text-xs text-muted-foreground" data-testid="text-cart-term">
                Registration for {years} year{years === 1 ? '' : 's'}
              </p>
              <p className="mt-1 break-all text-xs text-muted-foreground">
                {cart.map(item => item.domainName).join(', ')}
              </p>
            </div>

            <DomainTermSelect years={years} onChange={setYears} disabled={checkoutBusy} />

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

                {formFields.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">
                      Your account is missing some of the legal details the registrar needs. Add them once — they are
                      saved to your profile and reused for every purchase. Payment stays disabled until they are
                      filled in.
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {(showsCountry || formFields.some(field => field.key === 'phone')) && (
                        <div>
                          <Label htmlFor="cart-country">Country</Label>
                          <CountrySelect
                            id="cart-country"
                            value={registrant.countryCode}
                            onChange={chooseCountry}
                            className="mt-1"
                          />
                        </div>
                      )}
                      {formFields
                        .filter(field => field.key !== 'countryCode')
                        .map(field => (
                          <div key={field.key} className={field.key === 'street' ? 'sm:col-span-2' : undefined}>
                            <Label htmlFor={`cart-${field.key}`}>{field.label}</Label>
                            <Input
                              id={`cart-${field.key}`}
                              type={field.type ?? 'text'}
                              value={registrant[field.key]}
                              onChange={event => setContact(field.key, event.target.value)}
                              placeholder={field.placeholder}
                              inputMode={field.key === 'phone' ? 'tel' : undefined}
                              maxLength={field.key === 'phone' ? 24 : 120}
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

            {reservedCheckoutUrl && (
              <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                This domain is already reserved for your account and is waiting for payment. Complete the payment to
                register it.
              </p>
            )}

            {checkoutError && (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                {checkoutError}
              </p>
            )}

            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setCheckoutOpen(false)} disabled={checkoutBusy}>
                Cancel
              </Button>
              {reservedCheckoutUrl ? (
                <Button asChild data-testid="link-complete-cart-payment">
                  <a href={reservedCheckoutUrl}>Complete payment</a>
                </Button>
              ) : (
                <Button
                  type="submit"
                  disabled={!acceptedTerms || checkoutBusy || profileQuery.isLoading || !contactComplete}
                  data-testid="button-pay-domain-cart"
                >
                  {checkoutBusy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : null}
                  Pay {formatMoney(cartTotal, 'USD')}
                </Button>
              )}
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
