import { ArrowRight, ShoppingCart, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle,
} from '@/components/ui/drawer';
import { DomainTermSelect } from '@/components/domain-term-select';
import { cartItemTermPrice, formatMoney } from '@/lib/domain-cart';

export type DomainCartLine = {
  domainName: string;
  retailPrice: number;
  renewalRetailPrice: number | null;
  currency: string;
};

type DomainCartDrawerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: DomainCartLine[];
  total: number;
  years: number;
  onYearsChange: (years: number) => void;
  onRemove: (domainName: string) => void;
  onEmpty: () => void;
  onCheckout: () => void;
};

function renewalTotal(items: DomainCartLine[]) {
  return Math.round(
    items.reduce((sum, item) => sum + (item.renewalRetailPrice ?? item.retailPrice), 0) * 100,
  ) / 100;
}

/**
 * The cart opens over the page as a bottom sheet, so a person who taps
 * "Add" immediately sees what is in it instead of a summary parked at the
 * bottom of a long results list.
 */
export function DomainCartDrawer({
  open, onOpenChange, items, total, years, onYearsChange, onRemove, onEmpty, onCheckout,
}: DomainCartDrawerProps) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="sm:mx-auto sm:max-w-lg" data-testid="domain-cart-summary">
        <DrawerHeader className="px-5 pb-1 text-left">
          <DrawerTitle className="flex items-center gap-2 text-base">
            <ShoppingCart className="h-4 w-4 text-primary" />
            Your cart
          </DrawerTitle>
          <DrawerDescription className="text-xs">
            {items.length} domain{items.length === 1 ? '' : 's'} · {formatMoney(total, 'USD')} for{' '}
            {years} year{years === 1 ? '' : 's'}
          </DrawerDescription>
        </DrawerHeader>

        <div className="max-h-[45dvh] overflow-y-auto px-5">
          <ul className="divide-y divide-border">
            {items.map(item => (
              <li key={item.domainName} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{item.domainName}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {formatMoney(cartItemTermPrice(item, years), item.currency)} for {years} year
                    {years === 1 ? '' : 's'}
                    {item.renewalRetailPrice !== null
                      ? ` · renews at ${formatMoney(item.renewalRetailPrice, item.currency)}/yr`
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onRemove(item.domainName)}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  aria-label={`Remove ${item.domainName} from the cart`}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        </div>

        <DrawerFooter className="gap-2 border-t border-border px-5 pb-5">
          <DomainTermSelect years={years} onChange={onYearsChange} />
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">Renews at</span>
            <span className="font-medium" data-testid="text-cart-renewal-total">
              {formatMoney(renewalTotal(items), 'USD')}/yr
            </span>
          </div>
          <Button
            type="button"
            onClick={onCheckout}
            data-testid="button-continue-to-cart-checkout"
            className="h-11 rounded-xl font-semibold"
          >
            Continue to checkout
            <ArrowRight className="ml-2 h-4 w-4" />
          </Button>
          <div className="flex items-center justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onEmpty}
              className="text-muted-foreground"
            >
              Empty cart
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Keep browsing
            </Button>
          </div>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}

type DomainCartButtonProps = {
  count: number;
  total: number;
  onOpen: () => void;
};

/**
 * Floating cart button, shown on every page for as long as the cart has
 * something in it, so the cart is always one tap away.
 */
export function DomainCartButton({ count, total, onOpen }: DomainCartButtonProps) {
  if (count === 0) return null;
  return (
    <div className="fixed bottom-5 left-4 z-40 sm:left-6 lg:left-[16.5rem]">
      <button
        type="button"
        onClick={onOpen}
        data-testid="button-open-domain-cart"
        aria-label={`Open cart, ${count} domain${count === 1 ? '' : 's'}, ${formatMoney(total, 'USD')}`}
        className="flex items-center gap-2.5 rounded-full bg-primary py-2.5 pl-3 pr-5 text-sm font-semibold text-primary-foreground shadow-xl shadow-primary/25 ring-1 ring-primary-foreground/25 transition hover:-translate-y-0.5 hover:bg-primary/90 hover:shadow-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <span className="relative flex h-9 w-9 items-center justify-center rounded-full bg-primary-foreground/15">
          <ShoppingCart className="h-5 w-5" />
          <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-background px-1 text-[11px] font-bold text-primary ring-2 ring-primary">
            {count}
          </span>
        </span>
        <span className="flex flex-col items-start leading-tight">
          <span className="text-[10px] font-medium uppercase tracking-[0.12em] text-primary-foreground/75">
            Your cart
          </span>
          <span data-testid="text-cart-total">{formatMoney(total, 'USD')}</span>
        </span>
      </button>
    </div>
  );
}
