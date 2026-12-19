import { buildDnsRecordPayload, cloudflareApi } from "@workspace/cloudflare-integration";

export interface HostingDnsOutcome {
  configured: boolean;
  message: string;
}

interface DnsZone {
  id: string;
  name: string;
}

interface DnsRecordRow {
  id: string;
  name: string;
  type: string;
  content: string;
}

function domainSuffixes(hostname: string): string[] {
  const labels = hostname.toLowerCase().replace(/\.$/, "").split(".");
  return labels.slice(0, -1).map((_, index) => labels.slice(index).join("."));
}

function normalizeTarget(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

async function findZone(accessToken: string, hostname: string): Promise<DnsZone | null> {
  for (const candidate of domainSuffixes(hostname)) {
    const result = await cloudflareApi<DnsZone[]>(
      accessToken,
      `zones?name=${encodeURIComponent(candidate)}&per_page=50&page=1`,
    );
    const zone = (result.result ?? []).find(item => item.name.toLowerCase() === candidate);
    if (zone) return zone;
  }
  return null;
}

/**
 * Points a hosted custom domain at its site from the connected DNS account, so
 * adding a domain in hosting is enough when the domain lives in that account.
 * An existing record that belongs to something else is never overwritten.
 */
export async function pointHostingDomainAtSite(
  accessToken: string,
  hostname: string,
  target: string,
): Promise<HostingDnsOutcome> {
  const manual = `Add a CNAME record for ${hostname} pointing to ${target}, then check the status.`;
  let zone: DnsZone | null;
  try {
    zone = await findZone(accessToken, hostname);
  } catch {
    return { configured: false, message: manual };
  }
  if (!zone) return { configured: false, message: manual };

  let records: DnsRecordRow[];
  try {
    const result = await cloudflareApi<DnsRecordRow[]>(
      accessToken,
      `zones/${zone.id}/dns_records?name=${encodeURIComponent(hostname)}&per_page=100`,
    );
    records = result.result ?? [];
  } catch {
    return { configured: false, message: manual };
  }

  const conflict = records.find(
    record => record.type !== "CNAME" || normalizeTarget(record.content) !== normalizeTarget(target),
  );
  if (conflict) {
    return {
      configured: false,
      message: `${hostname} already has ${conflict.type === "A" || conflict.type === "AAAA" || conflict.type === "MX" ? "an" : "a"} ${conflict.type} record. Remove or update it, then check the status.`,
    };
  }
  if (records.length) {
    return { configured: true, message: `AfuCloud already points ${hostname} at this site.` };
  }

  try {
    await cloudflareApi(accessToken, `zones/${zone.id}/dns_records`, {
      method: "POST",
      body: JSON.stringify(
        buildDnsRecordPayload(
          { type: "CNAME", name: hostname, content: target, proxied: true, ttl: 1 },
          zone.name,
        ),
      ),
    });
  } catch {
    return { configured: false, message: manual };
  }
  return {
    configured: true,
    message: `AfuCloud connected ${hostname} automatically. A secure certificate is issued once DNS resolves.`,
  };
}
