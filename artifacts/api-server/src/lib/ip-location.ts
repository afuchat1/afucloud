export interface IpLocation {
  city: string | null;
  country: string | null;
  countryCode: string | null;
}

const LOOKUP_TIMEOUT_MS = 2_500;
const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000;
const FAILURE_TTL_MS = 10 * 60 * 1000;

// Addresses that can never resolve to a place: loopback, private, link-local and
// the IPv6 equivalents.
const UNROUTABLE_IP = /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i;

const cache = new Map<string, { value: IpLocation | null; expiresAt: number }>();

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
 * Best-effort place for a sign-in address. Never throws: a failed or slow lookup
 * only means the sign-in is recorded without a location.
 */
export async function lookupIpLocation(ip: string): Promise<IpLocation | null> {
  if (!ip || UNROUTABLE_IP.test(ip)) return null;

  const cached = cache.get(ip);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  let value: IpLocation | null = null;
  try {
    const response = await fetch(
      `https://ipwho.is/${encodeURIComponent(ip)}?fields=success,city,country,country_code`,
      { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) },
    );
    if (response.ok) {
      const body = await response.json() as {
        success?: boolean;
        city?: unknown;
        country?: unknown;
        country_code?: unknown;
      };
      if (body?.success !== false) {
        value = {
          city: text(body.city),
          country: text(body.country),
          countryCode: text(body.country_code),
        };
        if (!value.city && !value.country) value = null;
      }
    }
  } catch {
    value = null;
  }

  cache.set(ip, {
    value,
    expiresAt: Date.now() + (value ? SUCCESS_TTL_MS : FAILURE_TTL_MS),
  });
  return value;
}
