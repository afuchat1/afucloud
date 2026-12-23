import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, CircleAlert, Globe2, LoaderCircle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { API_BASE } from '@/lib/api-base';
import { Link } from '@/lib/navigation';
import { formatDate } from '@/lib/utils';
import {
  clearCartRegistrant,
  domainOrderStatusLabel,
  formatMoney,
  loadCartRegistrant,
  type CartOrder,
  type CartResponse,
} from '@/lib/domain-cart';
import { customFetchResponse } from '@workspace/api-client-react';

async function jsonFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await customFetchResponse(`${API_BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body as T;
}

const SETTLED = ['registered', 'processing', 'manual_review', 'registration_failed', 'refunded'];

/**
 * Landing screen after paying for a domain cart. The payment covered every
 * domain in the cart, so each paid order is submitted to the registrar here,
 * one after another, using the registrant details captured before checkout.
 */
export function DomainCartReturn({ groupId }: { groupId: string }) {
  const queryClient = useQueryClient();
  const registrant = useMemo(() => loadCartRegistrant(groupId), [groupId]);
  const submitted = useRef(new Set<string>());
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [problem, setProblem] = useState('');

  const cartQuery = useQuery<CartResponse>({
    queryKey: ['domain-cart', groupId],
    queryFn: () => jsonFetch<CartResponse>(`/v1/domains/registrations/cart/${encodeURIComponent(groupId)}`),
    refetchInterval: query => (query.state.data?.orders.every(order => SETTLED.includes(order.status)) ? false : 5000),
  });

  const orders = cartQuery.data?.orders ?? [];
  const paidOrders = orders.filter(order => order.status === 'paid');

  useEffect(() => {
    if (!registrant || submitting) return;
    const next = paidOrders.find(order => !submitted.current.has(order.id));
    if (!next) return;
    submitted.current.add(next.id);
    setSubmitting(next.id);
    setProblem('');
    void (async () => {
      try {
        await jsonFetch<CartOrder>(`/v1/domains/registrations/orders/${encodeURIComponent(next.id)}/register`, {
          method: 'POST',
          body: JSON.stringify({ registrant, contactExtensions: {} }),
        });
      } catch (error) {
        setProblem(error instanceof Error ? error.message : 'Registration could not be submitted.');
      } finally {
        setSubmitting(null);
        void queryClient.invalidateQueries({ queryKey: ['domain-cart', groupId] });
        void queryClient.invalidateQueries({ queryKey: ['domain-registration-orders'] });
      }
    })();
  }, [paidOrders, registrant, submitting, groupId, queryClient]);

  useEffect(() => {
    if (orders.length > 0 && orders.every(order => SETTLED.includes(order.status))) {
      clearCartRegistrant(groupId);
    }
  }, [orders, groupId]);

  const awaitingPayment = orders.some(order => order.status === 'pending_payment' || order.status === 'creating_checkout');

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-card-border bg-gradient-to-b from-primary/[0.06] to-transparent p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            {awaitingPayment ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Globe2 className="h-5 w-5" />}
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold tracking-tight sm:text-xl">
              {awaitingPayment ? 'Waiting for the payment to confirm' : 'Finishing your domain registration'}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {awaitingPayment
                ? 'This page updates by itself as soon as the payment provider confirms your cart.'
                : 'Every domain in your cart is registered with the same registrant details you confirmed before checkout.'}
            </p>
          </div>
        </div>
      </div>

      {!registrant && paidOrders.length > 0 && (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          Your browser no longer has the registrant details for this cart. Open each domain below to finish its registration.
        </p>
      )}

      {problem && (
        <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {problem}
        </p>
      )}

      <section className="overflow-hidden rounded-xl border border-card-border bg-card">
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <h3 className="font-semibold">Domains in this cart</h3>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void cartQuery.refetch()}
            disabled={cartQuery.isFetching}
          >
            <RefreshCw className={`mr-2 h-3.5 w-3.5 ${cartQuery.isFetching ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
        <div className="divide-y divide-border">
          {cartQuery.isLoading && (
            <p className="px-5 py-6 text-sm text-muted-foreground">Loading your cart…</p>
          )}
          {cartQuery.error && (
            <p className="px-5 py-6 text-sm text-destructive">
              {cartQuery.error instanceof Error ? cartQuery.error.message : 'Could not load the cart.'}
            </p>
          )}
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
                  {order.registrationYears} year{order.registrationYears === 1 ? '' : 's'} ·{' '}
                  {formatMoney(order.retailPrice, order.currency)}
                  {order.expiresAt ? ` · Renews by ${formatDate(order.expiresAt)}` : ''}
                </p>
                {order.error && <p className="mt-1 text-xs text-destructive">{order.error}</p>}
              </div>
              <div className="flex items-center gap-2">
                {submitting === order.id && <LoaderCircle className="h-4 w-4 animate-spin text-muted-foreground" />}
                {order.status === 'registered' && <CheckCircle2 className="h-4 w-4 text-emerald-600" />}
                {['manual_review', 'registration_failed', 'refunded'].includes(order.status) && (
                  <CircleAlert className="h-4 w-4 text-muted-foreground" />
                )}
                <Link
                  href={`/domains/register?registrationOrder=${encodeURIComponent(order.id)}`}
                  className="inline-flex h-8 items-center rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-accent"
                >
                  View order
                </Link>
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap gap-2">
        <Link
          href="/domains"
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-accent"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to domains
        </Link>
        <Link
          href="/domains/manage"
          className="inline-flex h-9 items-center rounded-md border border-input bg-background px-3 text-sm font-medium hover:bg-accent"
        >
          Manage connected domains
        </Link>
      </div>
    </div>
  );
}
