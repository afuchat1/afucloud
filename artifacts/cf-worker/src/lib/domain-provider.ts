// Works out where a domain's DNS is actually hosted, so the dashboard can offer
// the right next step: one click inside AfuCloud, Cloudflare authorization, or
// manual records at the customer's own provider.

const DNS_LOOKUP_TIMEOUT_MS = 5_000;

export type DnsProviderKind = "afucloud" | "cloudflare" | "other";

export interface DnsProviderInfo {
  kind: DnsProviderKind;
  name: string;
  nameservers: string[];
}

/** Nameserver suffixes of the DNS providers customers most often use. */
const NAMESERVER_PROVIDERS: Array<{ suffix: string; name: string; kind: DnsProviderKind }> = [
  // AfuCloud's own authoritative nameservers come first: a domain delegated to
  // them is served by AfuCloud DNS, not by any third party.
  { suffix: "afuchat.com", name: "AfuCloud DNS", kind: "afucloud" },
  { suffix: "ns.cloudflare.com", name: "Cloudflare", kind: "cloudflare" },
  { suffix: "cloudflare.com", name: "Cloudflare", kind: "cloudflare" },
  { suffix: "registrar-servers.com", name: "Namecheap", kind: "other" },
  { suffix: "domaincontrol.com", name: "GoDaddy", kind: "other" },
  { suffix: "squarespace.com", name: "Squarespace", kind: "other" },
  { suffix: "hostinger.com", name: "Hostinger", kind: "other" },
  { suffix: "awsdns", name: "Amazon Route 53", kind: "other" },
  { suffix: "azure-dns", name: "Azure DNS", kind: "other" },
  { suffix: "digitalocean.com", name: "DigitalOcean", kind: "other" },
  { suffix: "googledomains.com", name: "Google Cloud DNS", kind: "other" },
  { suffix: "porkbun.com", name: "Porkbun", kind: "other" },
  { suffix: "name.com", name: "Name.com", kind: "other" },
  { suffix: "gandi.net", name: "Gandi", kind: "other" },
  { suffix: "ionos.com", name: "IONOS", kind: "other" },
  { suffix: "nsone.net", name: "NS1", kind: "other" },
];

function normalizeNameserver(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

/** Classifies the nameservers that answer for a domain. */
export function providerFromNameservers(nameservers: string[]): DnsProviderInfo {
  const normalized = nameservers.map(normalizeNameserver).filter(Boolean);
  if (!normalized.length) return { kind: "other", name: "Unknown", nameservers: [] };
  for (const provider of NAMESERVER_PROVIDERS) {
    if (normalized.every(nameserver => nameserver.includes(provider.suffix))) {
      return { kind: provider.kind, name: provider.name, nameservers: normalized };
    }
  }
  const counts = new Map<string, number>();
  for (const nameserver of normalized) {
    const suffix = nameserver.split(".").slice(-2).join(".");
    counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
  }
  const [name] = [...counts.entries()].sort((left, right) => right[1] - left[1])[0];
  return { kind: "other", name, nameservers: normalized };
}

/** Asks public DNS which nameservers answer for a hostname. */
export async function lookupNameservers(hostname: string): Promise<string[]> {
  const url = new URL("https://cloudflare-dns.com/dns-query");
  url.searchParams.set("name", hostname);
  url.searchParams.set("type", "NS");
  const response = await fetch(url, {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(DNS_LOOKUP_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("DNS lookup failed");
  const dns = await response.json() as { Answer?: Array<{ data?: string }> };
  return (dns.Answer ?? []).map(answer => normalizeNameserver(answer.data ?? "")).filter(Boolean);
}
