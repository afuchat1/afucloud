import {
  createContext, useContext, useEffect, useMemo, useState,
  type Dispatch, type ReactNode, type SetStateAction,
} from 'react';
import { useRouter } from 'next/router';
import { DomainCartButton, DomainCartDrawer } from '@/components/domain-cart-drawer';
import { CART_ITEMS_KEY, cartTermTotal, loadCartItems, saveCartItems, type CartItem } from '@/lib/domain-cart';

type DomainCartValue = {
  items: CartItem[];
  setItems: Dispatch<SetStateAction<CartItem[]>>;
  count: number;
  total: number;
  years: number;
  setYears: (years: number) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Counts up each time checkout is asked for from outside the domains page. */
  checkoutRequest: number;
};

const DomainCartContext = createContext<DomainCartValue | null>(null);

/**
 * The cart lives above the pages, so the domains page, the sidebar and the cart
 * panel all read the same list. It is restored from the last visit and only
 * changes when the person adds, removes or empties it — no timer expires it.
 */
export function DomainCartProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [items, setItems] = useState<CartItem[]>(() => loadCartItems());
  const [years, setYears] = useState(1);
  const [open, setOpen] = useState(false);
  const [checkoutRequest, setCheckoutRequest] = useState(0);

  useEffect(() => {
    saveCartItems(items);
  }, [items]);

  // Another tab may change the cart; pick its version up instead of overwriting it.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === CART_ITEMS_KEY) setItems(loadCartItems());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const total = cartTermTotal(items, years);
  const value = useMemo<DomainCartValue>(() => ({
    items, setItems, count: items.length, total, years, setYears, open, setOpen, checkoutRequest,
  }), [items, total, years, open, checkoutRequest]);

  const continueToCheckout = () => {
    setOpen(false);
    setCheckoutRequest(current => current + 1);
    // Checkout lives on the domains page, so the cart opens it there.
    if (router.pathname !== '/domains') void router.push('/domains');
  };

  return (
    <DomainCartContext.Provider value={value}>
      {children}
      {/* One floating cart button for the whole app, so the cart is always visible. */}
      <DomainCartButton count={items.length} total={total} onOpen={() => setOpen(true)} />
      {/*
        The panel is mounted only while it is open. Left mounted, its modal layer
        kept the page blocked and pulled focus back after it closed, so the
        checkout form it opens could not be typed into.
      */}
      {open && (
        <DomainCartDrawer
          open
          onOpenChange={setOpen}
          items={items}
          total={total}
          years={years}
          onYearsChange={setYears}
          onRemove={domainName => setItems(current => current.filter(item => item.domainName !== domainName))}
          onEmpty={() => {
            setItems([]);
            setOpen(false);
          }}
          onCheckout={continueToCheckout}
        />
      )}
    </DomainCartContext.Provider>
  );
}

export function useDomainCart(): DomainCartValue {
  const value = useContext(DomainCartContext);
  if (!value) throw new Error('useDomainCart must be used inside DomainCartProvider');
  return value;
}
