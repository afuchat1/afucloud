import { ArrowRight, Clock, LoaderCircle, Trash2 } from 'lucide-react';
import { formatMoney, PAYMENT_WINDOW_DAYS, paymentDeadline } from '@/lib/domain-cart';
import { formatDate } from '@/lib/utils';

export type ReservedDomain = {
  id: string;
  domainName: string;
  purchaseUrl: string | null;
  currency: string;
  retailPrice: number;
  createdAt: string;
};

type DomainReservedPanelProps = {
  orders: ReservedDomain[];
  /** Clears one reservation and releases the domain. */
  onDiscard: (orderId: string) => void;
  /** Clears every reservation at once. */
  onDiscardAll: () => void;
  /** True while a discard is in flight, so the buttons cannot be double-fired. */
  busy?: boolean;
};

/**
 * Domains picked in an earlier visit whose payment never completed. Each one
 * links straight back to its checkout, so the payment can be finished here, and
 * can be discarded when the person no longer wants it.
 */
export function DomainReservedPanel({
  orders, onDiscard, onDiscardAll, busy = false,
}: DomainReservedPanelProps) {
  if (orders.length === 0) return null;
  return (
    <section
      data-testid="domain-reserved-panel"
      className="overflow-hidden rounded-2xl border border-primary/20 bg-card"
    >
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <Clock className="h-4 w-4 shrink-0 text-primary" />
        <h3 className="text-sm font-semibold">Reserved for you</h3>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
          {orders.length} awaiting payment
        </span>
        {orders.length > 1 && (
          <button
            type="button"
            onClick={onDiscardAll}
            disabled={busy}
            data-testid="button-discard-all-reservations"
            className="shrink-0 rounded-full px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            Discard all
          </button>
        )}
      </div>

      <ul className="divide-y divide-border">
        {orders.map(order => {
          const deadline = paymentDeadline(order.createdAt);
          return (
            <li key={order.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{order.domainName}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {formatMoney(order.retailPrice, order.currency)}
                  {deadline ? ` · held until ${formatDate(deadline)}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {order.purchaseUrl && (
                  <a
                    href={order.purchaseUrl}
                    data-testid={`link-complete-payment-${order.domainName}`}
                    className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                  >
                    Complete payment
                    <ArrowRight className="h-3.5 w-3.5" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => onDiscard(order.id)}
                  disabled={busy}
                  data-testid={`button-discard-reservation-${order.domainName}`}
                  aria-label={`Discard the reservation for ${order.domainName}`}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                >
                  {busy
                    ? <LoaderCircle className="h-4 w-4 animate-spin" />
                    : <Trash2 className="h-4 w-4" />}
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <p className="border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
        Unpaid reservations are released after {PAYMENT_WINDOW_DAYS} days, then the domain is available to anyone again.
      </p>
    </section>
  );
}
