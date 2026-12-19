/** Place resolved from a sign-in address. */
export interface IpLocation {
  city: string | null;
  country: string | null;
  countryCode: string | null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 120) : null;
}

/** "Kampala, Uganda" when both parts are known, otherwise whichever part is. */
export function formatIpLocation(
  location: Pick<IpLocation, "city" | "country"> | null | undefined,
): string | null {
  const city = text(location?.city);
  const country = text(location?.country);
  if (city && country) return `${city}, ${country}`;
  return country ?? city ?? null;
}

/**
 * Place for a sign-in address. Cloudflare already resolved it for the request,
 * so no external lookup is needed here.
 */
export function requestIpLocation(cf: unknown): IpLocation | null {
  const properties = cf && typeof cf === "object"
    ? cf as { city?: unknown; country?: unknown }
    : null;
  const city = text(properties?.city);
  const countryCode = text(properties?.country)?.toUpperCase() ?? null;
  let country: string | null = null;
  if (countryCode) {
    try {
      country = new Intl.DisplayNames(["en"], { type: "region" }).of(countryCode) ?? null;
    } catch {
      country = null;
    }
  }
  if (!city && !country && !countryCode) return null;
  return { city, country, countryCode };
}
