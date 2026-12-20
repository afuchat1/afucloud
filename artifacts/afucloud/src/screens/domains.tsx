import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight, CheckCircle2, CircleAlert, Globe2, LoaderCircle, Search, Settings2,
} from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { CloudflareResultToast } from '@/components/cloudflare-result';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { API_BASE } from '@/lib/api-base';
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
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body as T;
}

function money(value: number | null | undefined, currency = 'USD') {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Unavailable';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value);
  } catch {
    return 'Unavailable';
  }
}

function statusLabel(status: string) {
  return ({
    creating_checkout: 'Starting checkout',
    pending_payment: 'Awaiting payment',
    paid: 'Payment confirmed',
    registering: 'Submitting registration',
    processing: 'Registration processing',
    registered: 'Registered',
    registration_failed: 'Registration failed',
    checkout_failed: 'Checkout failed',
    refunded: 'Refunded',
    manual_review: 'Under review',
  } as Record<string, string>)[status] ?? status;
}

/** True when AfuCloud can actually sell this result. */
function buyable(result: SearchResult) {
  return result.availabilityStatus === 'available' &&
    result.registrable &&
    result.tier.toLowerCase() !== 'premium' &&
    result.currency.toUpperCase() === 'USD' &&
    typeof result.retailPrice === 'number';
}

export default function DomainsPage() {
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const ordersQuery = useQuery<DomainOrder[]>({
    queryKey: ['domain-registration-orders'],
    queryFn: () => jsonFetch<DomainOrder[]>('/v1/domains/registrations/orders'),
  });

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    const query = term.trim();
    if (!query) return;
    setBusy(true);
    setError('');
    setResults([]);
    setSearched(false);
    try {
      const response = await jsonFetch<DomainRegistrationSearchResponse>(
        `/v1/domains/registrations/search?q=${encodeURIComponent(query)}`,
      );
      const next = Array.isArray(response.results) ? response.results : [];
      setResults(next);
      setSearched(true);
      if (!next.length) setError('No matching domains were returned. Try another name.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Domain search is temporarily unavailable.');
    } finally {
      setBusy(false);
    }
  };

  const orders = ordersQuery.data ?? [];

  return (
    <div className="space-y-6">
      <CloudflareResultToast />

      <PageHeader
        title="Domain names"
        description="Search for the name you want, then buy it with your AfuCloud account."
        docsSection="domains"
        actions={
          <Link
            href="/domains/manage"
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-accent"
          >
            <Settings2 className="h-4 w-4" />
            Manage domains
          </Link>
        }
      />

      <section className="overflow-hidden rounded-xl border border-card-border bg-gradient-to-b from-primary/[0.06] to-transparent">
        <div className="mx-auto max-w-2xl px-5 py-10 text-center sm:px-6">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Globe2 className="h-5 w-5" />
          </div>
          <h2 className="mt-4 text-xl font-semibold tracking-tight sm:text-2xl">Find your next domain</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Live availability and pricing. Buy in a minute, then point it at AfuCloud or anywhere else.
          </p>
          <form onSubmit={search} className="mt-6 flex flex-col gap-2 sm:flex-row">
            <Input
              value={term}
              onChange={event => setTerm(event.target.value)}
              placeholder="Search a name or a domain, e.g. mybrand.com"
              aria-label="Domain name to search"
              data-testid="input-domain-search"
              maxLength={253}
              autoFocus
              className="h-11 flex-1 text-base"
            />
            <Button type="submit" disabled={busy} className="h-11 shrink-0 px-5" data-testid="button-search-domains">
              {busy ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <Search className="mr-2 h-4 w-4" />}
              Search
            </Button>
          </form>
          <p className="mt-3 text-xs text-muted-foreground">
            Search a bare name to compare common extensions, or type the full domain you want.
          </p>
        </div>
      </section>

      {error && (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error}
        </p>
      )}

      {results.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-end justify-between gap-3">
            <div>
              <h3 className="font-semibold">Results for “{term.trim()}”</h3>
              <p className="text-xs text-muted-foreground">Availability is checked live before you can buy.</p>
            </div>
            {busy && <span className="text-xs text-muted-foreground">Checking…</span>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {results.map(result => {
              const purchasable = buyable(result);
              return (
                <article
                  key={result.domainName}
                  className="flex flex-col justify-between rounded-xl border border-card-border bg-card p-4"
                  data-testid={`result-domain-${result.domainName}`}
                >
                  <div className="min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="truncate font-semibold">{result.domainName}</h4>
                      {purchasable
                        ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                        : <CircleAlert className="h-4 w-4 shrink-0 text-muted-foreground" />}
                    </div>
                    {purchasable ? (
                      <p className="mt-2 text-sm">
                        <span className="text-lg font-semibold">{money(result.retailPrice, result.currency)}</span>
                        <span className="text-muted-foreground"> first year</span>
                      </p>
                    ) : (
                      <p className="mt-2 text-sm text-muted-foreground">
                        {result.availabilityStatus === 'taken'
                          ? 'Already registered'
                          : result.reason || 'Not available through AfuCloud'}
                      </p>
                    )}
                  </div>
                  <div className="mt-4 flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {purchasable
                        ? `${money(result.renewalRetailPrice, result.currency)} renewal / year`
                        : result.availabilityStatus === 'unknown' ? 'Check again' : 'Unavailable'}
                    </span>
                    {purchasable ? (
                      <Link
                        href={`/domains/register?domainName=${encodeURIComponent(result.domainName)}`}
                        data-testid={`link-register-domain-${result.domainName}`}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                      >
                        Buy
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    ) : (
                      <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                        {result.availabilityStatus === 'taken' ? 'Taken' : 'Unavailable'}
                      </span>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {!searched && !busy && results.length === 0 && (
        <section className="grid gap-3 sm:grid-cols-3">
          {[
            { step: '1', title: 'Search', text: 'Type the name you want and see live availability.' },
            { step: '2', title: 'Buy', text: 'Your registrant details come from your profile — no forms to retype.' },
            { step: '3', title: 'Use it', text: 'Point the domain at AfuCloud or keep your own DNS.' },
          ].map(item => (
            <div key={item.step} className="rounded-xl border border-card-border bg-card p-4">
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                {item.step}
              </span>
              <h3 className="mt-3 text-sm font-semibold">{item.title}</h3>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{item.text}</p>
            </div>
          ))}
        </section>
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
                      {statusLabel(order.status)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Ordered {formatDate(order.createdAt)} · {order.registrationYears} year{order.registrationYears === 1 ? '' : 's'} ·{' '}
                    {money(order.retailPrice, order.currency)}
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

      <p className="text-xs text-muted-foreground">
        Need DNS records for a domain you already own?{' '}
        <Link href="/domains/manage" className="font-medium text-primary hover:underline">Manage connected domains</Link>.
      </p>
    </div>
  );
}
