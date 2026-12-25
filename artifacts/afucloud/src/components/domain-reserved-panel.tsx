import { ArrowRight, Clock } from 'lucide-react';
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

/**
 * Domains picked in an earlier visit whose payment never completed. Each one
 * links straight back to its checkout, so the payment can be finished here.
 */
export function DomainReservedPanel({ orders }: { orders: ReservedDomain[] }) {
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
              {order.purchaseUrl && (
                <a
                  href={order.purchaseUrl}
                  data-testid={`link-complete-payment-${order.domainName}`}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90"
                >
                  Complete payment
                  <ArrowRight className="h-3.5 w-3.5" />
                </a>
              )}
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
