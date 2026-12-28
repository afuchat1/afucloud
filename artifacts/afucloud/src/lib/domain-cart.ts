/**
 * Shared pieces of the domain cart: the legal registrant captured before
 * checkout, kept in session storage so the return journey from the payment
 * provider can finish the registration without asking again.
 */

export type CartRegistrant = {
  email: string;
  phone: string;
  name: string;
  organization: string;
  street: string;
  city: string;
  state: string;
  postalCode: string;
  countryCode: string;
};

export type CartOrder = {
  id: string;
  domainName: string;
  status: string;
  registrationYears: number;
  purchaseUrl: string | null;
  currency: string;
  retailPrice: number;
  renewalRetailPrice: number;
  registeredAt: string | null;
  expiresAt: string | null;
  error: string | null;
  checkoutGroupId: string | null;
  createdAt: string;
};

export type CartResponse = {
  groupId: string;
  orders: CartOrder[];
};

export function formatMoney(value: number | null | undefined, currency = 'USD') {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Unavailable';
  if (!/^[A-Z]{3}$/.test(currency)) return 'Unavailable';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value);
  } catch {
    return 'Unavailable';
  }
}

export function domainOrderStatusLabel(status: string) {
  return ({
    creating_checkout: 'Starting checkout',
    pending_payment: 'Awaiting payment',
    cancelled: 'Reservation cancelled',
    paid: 'Payment confirmed',
    registering: 'Submitting registration',
    processing: 'Registration processing',
    registered: 'Registered',
    registration_failed: 'Registration failed',
    checkout_failed: 'Checkout failed',
    refunded: 'Refunded',
    manual_review: 'AfuCloud review required',
  } as Record<string, string>)[status] ?? status;
}

export const emptyCartRegistrant: CartRegistrant = {
  email: '', phone: '', name: '', organization: '', street: '', city: '', state: '', postalCode: '', countryCode: '',
};

export type RegistrantField = {
  key: keyof CartRegistrant;
  label: string;
  placeholder: string;
  type?: string;
};

const REGISTRANT_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The phone field keeps the number as it was typed — with the calling code but
 * no dot — and the registrar's "+256.700000000" form is written when the number
 * is sent on. Only the digits matter here: the exact form is checked then.
 */
function phoneIsComplete(value: string): boolean {
  const digits = value.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

/**
 * The account details the registrar still needs. The purchase files the signed-in
 * profile, so only these fields are ever asked for, and only when they are absent.
 */
export function missingRegistrantFields(person: CartRegistrant): RegistrantField[] {
  const missing: RegistrantField[] = [];
  if (!person.name.trim()) missing.push({ key: 'name', label: 'Full legal name', placeholder: 'Jane Doe' });
  if (!REGISTRANT_EMAIL.test(person.email.trim())) {
    missing.push({ key: 'email', label: 'Email', placeholder: 'name@example.com', type: 'email' });
  }
  if (!phoneIsComplete(person.phone)) {
    missing.push({ key: 'phone', label: 'Phone', placeholder: '+256700000000', type: 'tel' });
  }
  if (!person.street.trim()) missing.push({ key: 'street', label: 'Street address', placeholder: '1 Main Street' });
  if (!person.city.trim()) missing.push({ key: 'city', label: 'City', placeholder: 'Kampala' });
  if (!person.postalCode.trim()) missing.push({ key: 'postalCode', label: 'Postal code', placeholder: '00000' });
  if (!/^[A-Za-z]{2}$/.test(person.countryCode.trim())) {
    missing.push({ key: 'countryCode', label: 'Country code', placeholder: 'UG' });
  }
  return missing;
}

export type CartItem = {
  domainName: string;
  retailPrice: number;
  renewalRetailPrice: number | null;
  currency: string;
};

/** The term lengths a cart can be bought for, in years. */
export const CART_TERM_OPTIONS = [1, 2, 3, 5, 10] as const;

/**
 * What one domain costs over a whole term. The first year carries the
 * registration price and every further year is billed at the renewal price.
 */
export function cartItemTermPrice(
  item: Pick<CartItem, 'retailPrice' | 'renewalRetailPrice'>,
  years: number,
): number {
  const extraYears = Math.max(0, Math.trunc(years) - 1);
  const renewal = item.renewalRetailPrice ?? item.retailPrice;
  return Math.round((item.retailPrice + renewal * extraYears) * 100) / 100;
}

/** The cart total for the chosen registration term. */
export function cartTermTotal(items: CartItem[], years: number): number {
  return Math.round(items.reduce((sum, item) => sum + cartItemTermPrice(item, years), 0) * 100) / 100;
}

/** How long an unpaid reservation is held before it is released. */
export const PAYMENT_WINDOW_DAYS = 7;

/** When an unpaid reservation is cancelled and the domain is released. */
export function paymentDeadline(createdAt: string): string | null {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return null;
  return new Date(created + PAYMENT_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

export const CART_ITEMS_KEY = 'afucloud:domain-cart:items';

function isCartItem(value: unknown): value is CartItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<CartItem>;
  return typeof item.domainName === 'string' &&
    item.domainName.length > 0 &&
    typeof item.retailPrice === 'number' &&
    Number.isFinite(item.retailPrice) &&
    typeof item.currency === 'string';
}

/**
 * The cart survives a visit, so a person who left to find a card can come back
 * and finish paying for the domains they picked.
 */
export function loadCartItems(): CartItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CART_ITEMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isCartItem).map(item => ({
      domainName: item.domainName,
      retailPrice: item.retailPrice,
      renewalRetailPrice: typeof item.renewalRetailPrice === 'number' ? item.renewalRetailPrice : null,
      currency: item.currency,
    }));
  } catch {
    return [];
  }
}

/**
 * Drops the domains a person just discarded, so a released reservation does not
 * stay in the cart and get offered for checkout again.
 */
export function withoutCartDomains(items: CartItem[], domainNames: Iterable<string>): CartItem[] {
  const removed = new Set(domainNames);
  if (removed.size === 0) return items;
  return items.filter(item => !removed.has(item.domainName));
}

export function saveCartItems(items: CartItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    if (items.length === 0) window.localStorage.removeItem(CART_ITEMS_KEY);
    else window.localStorage.setItem(CART_ITEMS_KEY, JSON.stringify(items));
  } catch {
    // The cart is a convenience copy; checkout still works without it.
  }
}

const COUNTRY_CODE_KEY = 'afucloud:domain-cart:country-code';

/**
 * The country code last entered at checkout. A profile that stores the country
 * as a name leaves the field empty, so the code is kept here instead of being
 * typed again for every purchase.
 */
export function rememberedCountryCode(): string {
  if (typeof window === 'undefined') return '';
  try {
    const saved = window.localStorage.getItem(COUNTRY_CODE_KEY) || '';
    return /^[A-Za-z]{2}$/.test(saved) ? saved.toUpperCase() : '';
  } catch {
    return '';
  }
}

export function rememberCountryCode(code: string): void {
  if (typeof window === 'undefined' || !/^[A-Za-z]{2}$/.test(code)) return;
  try {
    window.localStorage.setItem(COUNTRY_CODE_KEY, code.toUpperCase());
  } catch {
    // Remembering is a convenience; checkout still works without it.
  }
}

const CART_REGISTRANT_PREFIX = 'afucloud:domain-cart:';
const CART_REGISTRANT_TTL_MS = 30 * 60 * 1000;

function cartRegistrantKey(groupId: string) {
  return `${CART_REGISTRANT_PREFIX}${groupId}`;
}

export function saveCartRegistrant(groupId: string, registrant: CartRegistrant): boolean {
  try {
    window.sessionStorage.setItem(
      cartRegistrantKey(groupId),
      JSON.stringify({ savedAt: Date.now(), registrant }),
    );
    return true;
  } catch {
    return false;
  }
}

export function loadCartRegistrant(groupId: string): CartRegistrant | null {
  try {
    const key = cartRegistrantKey(groupId);
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; registrant?: Partial<CartRegistrant> };
    const person = parsed.registrant;
    if (
      typeof parsed.savedAt !== 'number' ||
      Date.now() - parsed.savedAt > CART_REGISTRANT_TTL_MS ||
      !person ||
      typeof person.email !== 'string' ||
      typeof person.phone !== 'string' ||
      typeof person.name !== 'string' ||
      typeof person.street !== 'string' ||
      typeof person.city !== 'string' ||
      typeof person.state !== 'string' ||
      typeof person.postalCode !== 'string' ||
      typeof person.countryCode !== 'string'
    ) {
      window.sessionStorage.removeItem(key);
      return null;
    }
    return {
      email: person.email,
      phone: person.phone,
      name: person.name,
      organization: typeof person.organization === 'string' ? person.organization : '',
      street: person.street,
      city: person.city,
      state: person.state,
      postalCode: person.postalCode,
      countryCode: person.countryCode,
    };
  } catch {
    return null;
  }
}

export function clearCartRegistrant(groupId: string) {
  try {
    window.sessionStorage.removeItem(cartRegistrantKey(groupId));
  } catch {
    // Best-effort cleanup; the API already holds the registration result.
  }
}
