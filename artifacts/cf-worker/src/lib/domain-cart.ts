/** Largest number of domains one cart checkout may contain. */
export const MAX_CART_DOMAINS = 10;

/**
 * Cleans the domain list a cart checkout was submitted with: trims each entry,
 * drops empties and repeats, and keeps the order the person picked them in.
 */
export function cartDomainNames(raw: unknown, normalize: (value: unknown) => string): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const hostname = normalize(entry);
    if (hostname) seen.add(hostname);
  }
  return [...seen];
}

/**
 * What the cart charges: the sum of each domain's first-year retail price,
 * rounded once at the end so a cart total always matches the line items.
 */
export function cartTotal(prices: Array<number | null | undefined>): number {
  const sum = prices.reduce<number>(
    (total, price) => (typeof price === "number" && Number.isFinite(price) ? total + price : total),
    0,
  );
  return Math.round(sum * 100) / 100;
}

export function cartPlanTitle(count: number): string {
  return `Domain registration: ${count} domain${count === 1 ? "" : "s"}`;
}
