import { buildDnsRecordPayload, cloudflareApi } from "@workspace/cloudflare-integration";
import { AFUCLOUD_SITE_DOMAIN, platformSiteHostname } from "@workspace/hosting-core";
import { addPagesDomain, listPagesDomains } from "./cloudflare-pages";

export interface HostingDnsOutcome {
  configured: boolean;
  message: string;
}

const DEFAULT_HOSTING_CNAME_DOMAIN = AFUCLOUD_SITE_DOMAIN;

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

/**
 * The platform domain every site is pointed at, so customers never publish a
 * provider hostname in their DNS. Overridable per environment.
 */
export function hostingCnameDomain(env: { AFU_HOSTING_CNAME_DOMAIN?: string }): string {
  const domain = normalizeTarget(env.AFU_HOSTING_CNAME_DOMAIN || DEFAULT_HOSTING_CNAME_DOMAIN);
  const labels = domain.split(".");
  if (labels.length < 2 || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return DEFAULT_HOSTING_CNAME_DOMAIN;
  }
  return domain;
}

export function platformHostingTarget(
  env: { AFU_HOSTING_CNAME_DOMAIN?: string },
  providerProjectName: string,
): string {
  return platformSiteHostname(providerProjectName, hostingCnameDomain(env));
}

/**
 * Attaches the platform-owned hostname of a site (`preview-<site>.afuchat.com`)
 * to its provider project and returns the CNAME target customers should use.
 * The provider hostname stays a fallback when the platform hostname cannot be
 * attached, so a domain never points at a hostname that does not resolve.
 */
export async function ensurePlatformHostingTarget(
  accessToken: string,
  env: { AFU_HOSTING_CNAME_DOMAIN?: string },
  accountId: string,
  providerProjectName: string,
): Promise<string> {
  const providerTarget = `${providerProjectName}.pages.dev`;
  const target = platformHostingTarget(env, providerProjectName);
  try {
    const domains = await listPagesDomains(accessToken, accountId, providerProjectName);
    if (!domains.some(domain => normalizeTarget(domain.name) === target)) {
      await addPagesDomain(accessToken, accountId, providerProjectName, target);
    }
    // Attaching the hostname does not create its DNS record through the API, so
    // the platform hostname is only usable once its CNAME exists in the zone.
    await ensurePlatformTargetRecord(accessToken, target, providerTarget);
    return target;
  } catch {
    return providerTarget;
  }
}

/**
 * Creates the CNAME that publishes a site on its platform hostname, when the
 * platform domain's zone is reachable with the connected account.
 */
async function ensurePlatformTargetRecord(
  accessToken: string,
  hostname: string,
  providerTarget: string,
): Promise<void> {
  const zone = await findZone(accessToken, hostname);
  if (!zone) throw new Error(`${hostname} is not in a reachable zone`);
  const existing = await cloudflareApi<DnsRecordRow[]>(
    accessToken,
    `zones/${zone.id}/dns_records?name=${encodeURIComponent(hostname)}&per_page=100`,
  );
  if ((existing.result ?? []).length) return;
  await cloudflareApi(accessToken, `zones/${zone.id}/dns_records`, {
    method: "POST",
    body: JSON.stringify(
      buildDnsRecordPayload(
        { type: "CNAME", name: hostname, content: providerTarget, proxied: true, ttl: 1 },
        zone.name,
      ),
    ),
  });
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
