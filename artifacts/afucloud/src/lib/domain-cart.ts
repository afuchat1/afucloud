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
// Cloudflare writes a phone as a calling code, a dot, then the national number.
const REGISTRANT_PHONE = /^\+[1-9]\d{0,2}\.\d{4,14}$/;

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
  if (!REGISTRANT_PHONE.test(person.phone.trim())) {
    missing.push({ key: 'phone', label: 'Phone', placeholder: '+256.700000000', type: 'tel' });
  }
  if (!person.street.trim()) missing.push({ key: 'street', label: 'Street address', placeholder: '1 Main Street' });
  if (!person.city.trim()) missing.push({ key: 'city', label: 'City', placeholder: 'Kampala' });
  if (!person.postalCode.trim()) missing.push({ key: 'postalCode', label: 'Postal code', placeholder: '00000' });
  if (!/^[A-Za-z]{2}$/.test(person.countryCode.trim())) {
    missing.push({ key: 'countryCode', label: 'Country code', placeholder: 'UG' });
  }
  return missing;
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
