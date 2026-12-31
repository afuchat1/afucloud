import { buildDnsRecordPayload, cloudflareApi } from "@workspace/cloudflare-integration";
import { AFUCLOUD_SITE_DOMAIN, platformSiteHostname } from "@workspace/hosting-core";
import { addPagesDomain, deletePagesDomain, listPagesDomains } from "./cloudflare-pages";
import {
  hasApexWwwRedirect,
  REDIRECT_PHASE,
  type RedirectRule,
  type RedirectRuleset,
  withApexWwwRedirect,
  withoutApexWwwRedirect,
} from "./hosting-redirect-rules";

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

const DNS_LOOKUP_TIMEOUT_MS = 5_000;

/** The hostname suffix of a site AfuCloud published through Cloudflare Pages. */
const PAGES_HOSTNAME_SUFFIX = ".pages.dev";

/**
 * The proxied placeholder record a Worker custom domain is published as. The
 * provider creates it itself, so it is the site's own record, never a conflict.
 */
const WORKERS_PLACEHOLDER_ADDRESS = "100::";

export interface HostingDnsRecord {
  type: "A" | "CNAME";
  values: string[];
}

/**
 * The record one hostname needs. A root domain cannot hold a CNAME, so it gets
 * an A record on the platform's addresses; every subdomain is a CNAME to the
 * platform hostname.
 */
export function hostingDnsRecord(apex: boolean, target: string, addresses: string[]): HostingDnsRecord {
  if (apex && addresses.length) return { type: "A", values: addresses.map(normalizeTarget) };
  return { type: "CNAME", values: [normalizeTarget(target)] };
}

async function queryDns(name: string, type: "A" | "NS"): Promise<Array<{ type?: number; data?: string }>> {
  const url = new URL("https://cloudflare-dns.com/dns-query");
  url.searchParams.set("name", name);
  url.searchParams.set("type", type);
  const response = await fetch(url, {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(DNS_LOOKUP_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("DNS lookup failed");
  const dns = await response.json() as { Answer?: Array<{ type?: number; data?: string }> };
  return dns.Answer ?? [];
}

/**
 * True when the hostname is the apex of its own zone, which public DNS answers
 * with NS records. The label count is only a fallback, so a lookup hiccup never
 * hides a domain from the dashboard.
 */
export async function isApexHostname(hostname: string): Promise<boolean> {
  try {
    const answers = await queryDns(hostname, "NS");
    return answers.some(answer => answer.type === 2 && Boolean(answer.data?.trim()));
  } catch {
    return hostname.split(".").length === 2;
  }
}

/** IPv4 addresses the platform hostname answers on, used for apex A records. */
export async function resolvePlatformAddresses(target: string): Promise<string[]> {
  try {
    const answers = await queryDns(target, "A");
    return answers
      .filter(answer => answer.type === 1 && Boolean(answer.data))
      .map(answer => normalizeTarget(answer.data as string))
      .filter(address => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(address));
  } catch {
    return [];
  }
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
  platformHostname?: string | null,
): string {
  // The address stored on the site is the one people already share, so it wins
  // over anything derived from the internal provider project name.
  if (platformHostname) return normalizeTarget(platformHostname);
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
  platformHostname?: string | null,
): Promise<string> {
  const providerTarget = `${providerProjectName}.pages.dev`;
  const target = platformHostingTarget(env, providerProjectName, platformHostname);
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
  options: { apex?: boolean; addresses?: string[] } = {},
): Promise<HostingDnsOutcome> {
  const desired = hostingDnsRecord(Boolean(options.apex), target, options.addresses ?? []);
  const manual = desired.type === "A"
    ? `Add an A record for ${hostname} pointing to ${desired.values.join(" and ")}, then check the status.`
    : `Add a CNAME record for ${hostname} pointing to ${target}, then check the status.`;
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

  const matches = (record: DnsRecordRow) =>
    (record.type.toUpperCase() === "AAAA" &&
      normalizeTarget(record.content) === WORKERS_PLACEHOLDER_ADDRESS) ||
    (record.type.toUpperCase() === desired.type &&
      desired.values.some(value => normalizeTarget(record.content) === normalizeTarget(value)));

  const conflict = records.find(record => !matches(record));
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
    for (const value of desired.values) {
      await cloudflareApi(accessToken, `zones/${zone.id}/dns_records`, {
        method: "POST",
        body: JSON.stringify(
          buildDnsRecordPayload(
            { type: desired.type, name: hostname, content: value, proxied: true, ttl: 1 },
            zone.name,
          ),
        ),
      });
    }
  } catch {
    return { configured: false, message: manual };
  }
  return {
    configured: true,
    message: `AfuCloud connected ${hostname} automatically. A secure certificate is issued once DNS resolves.`,
  };
}

async function redirectRules(accessToken: string, zoneId: string): Promise<RedirectRule[]> {
  try {
    const result = await cloudflareApi<RedirectRuleset>(
      accessToken,
      `zones/${zoneId}/rulesets/phases/${REDIRECT_PHASE}/entrypoint`,
    );
    return result.result?.rules ?? [];
  } catch {
    return [];
  }
}

/**
 * Sends visitors of a root domain to its www host, so the site has one address
 * instead of two. Only the zone holding the domain can carry the rule; a domain
 * living elsewhere gets the manual instruction instead.
 */
export async function forwardApexToWww(accessToken: string, hostname: string): Promise<HostingDnsOutcome> {
  const manual = `Add a redirect from ${hostname} to www.${hostname} at your DNS provider.`;
  let zone: DnsZone | null;
  try {
    zone = await findZone(accessToken, hostname);
  } catch {
    return { configured: false, message: manual };
  }
  if (!zone) return { configured: false, message: manual };

  try {
    const rules = await redirectRules(accessToken, zone.id);
    if (!hasApexWwwRedirect(rules, hostname)) {
      await cloudflareApi(accessToken, `zones/${zone.id}/rulesets/phases/${REDIRECT_PHASE}/entrypoint`, {
        method: "PUT",
        body: JSON.stringify({ rules: withApexWwwRedirect(rules, hostname) }),
      });
    }
    return { configured: true, message: `${hostname} forwards to www.${hostname}.` };
  } catch {
    return { configured: false, message: manual };
  }
}

/** Drops the root-to-www redirect of a hostname, best effort, when it is removed. */
export async function removeApexWwwRedirect(accessToken: string, hostname: string): Promise<void> {
  try {
    const zone = await findZone(accessToken, hostname);
    if (!zone) return;
    const rules = await redirectRules(accessToken, zone.id);
    if (!hasApexWwwRedirect(rules, hostname)) return;
    const remaining = withoutApexWwwRedirect(rules, hostname);
    const path = `zones/${zone.id}/rulesets/phases/${REDIRECT_PHASE}/entrypoint`;
    if (remaining.length) {
      await cloudflareApi(accessToken, path, { method: "PUT", body: JSON.stringify({ rules: remaining }) });
    } else {
      await cloudflareApi(accessToken, path, { method: "DELETE" });
    }
  } catch {
    // A leftover redirect is harmless once the domain no longer serves the site.
  }
}

/**
 * Removes the DNS records a hosted hostname published, so deleting a site
 * leaves no record behind. Only records already aimed at the site's targets are
 * deleted, so an unrelated record with the same name is never touched.
 */
export async function removeHostingDomainRecords(
  accessToken: string,
  hostname: string,
  targets: string[],
): Promise<void> {
  if (!targets.length) return;
  try {
    const zone = await findZone(accessToken, hostname);
    if (!zone) return;
    const existing = await cloudflareApi<DnsRecordRow[]>(
      accessToken,
      `zones/${zone.id}/dns_records?name=${encodeURIComponent(hostname)}&per_page=100`,
    );
    const wanted = new Set(targets.map(normalizeTarget));
    for (const record of existing.result ?? []) {
      if (!wanted.has(normalizeTarget(record.content))) continue;
      await cloudflareApi(accessToken, `zones/${zone.id}/dns_records/${record.id}`, { method: "DELETE" });
    }
  } catch {
    // A record the connected account cannot reach must not block deletion.
  }
}

/**
 * A hostname can only be attached to a site while the provider owns its DNS
 * record. Moving a domain between sites leaves the old site's CNAME in place,
 * which blocks the attach, so that leftover record is cleared first. A record
 * aimed anywhere else is never touched.
 */
export async function clearStaleSiteRecords(accessToken: string, hostname: string): Promise<boolean> {
  try {
    const zone = await findZone(accessToken, hostname);
    if (!zone) return false;
    const existing = await cloudflareApi<DnsRecordRow[]>(
      accessToken,
      `zones/${zone.id}/dns_records?name=${encodeURIComponent(hostname)}&per_page=100`,
    );
    let removed = false;
    for (const record of existing.result ?? []) {
      if (!normalizeTarget(record.content ?? "").endsWith(PAGES_HOSTNAME_SUFFIX)) continue;
      await cloudflareApi(accessToken, `zones/${zone.id}/dns_records/${record.id}`, { method: "DELETE" });
      removed = true;
    }
    return removed;
  } catch {
    return false;
  }
}

/**
 * Clears a site out of the account: every hostname it published — its custom
 * domains and the platform hostname — is detached from the provider project and
 * its DNS record removed. The provider project can then be deleted without
 * leaving a hostname aimed at a site that no longer exists.
 */
export async function detachHostedSiteDomains(
  accessToken: string,
  env: { AFU_HOSTING_CNAME_DOMAIN?: string },
  accountId: string,
  providerProjectName: string,
  platformHostname?: string | null,
): Promise<void> {
  const providerHost = normalizeTarget(`${providerProjectName}.pages.dev`);
  const platformHost = normalizeTarget(platformHostingTarget(env, providerProjectName, platformHostname));
  const addresses = await resolvePlatformAddresses(platformHost);
  let domains: Array<{ name: string }>;
  try {
    domains = await listPagesDomains(accessToken, accountId, providerProjectName);
  } catch {
    return;
  }
  for (const domain of domains) {
    const hostname = normalizeTarget(domain.name ?? "");
    if (!hostname || hostname === providerHost) continue;
    const targets = hostname === platformHost ? [providerHost] : [platformHost, ...addresses];
    await deletePagesDomain(accessToken, accountId, providerProjectName, hostname).catch(() => {});
    await removeHostingDomainRecords(accessToken, hostname, targets);
    await removeApexWwwRedirect(accessToken, hostname);
  }
  // The platform hostname is cleared even when it is no longer attached as a
  // custom domain, so no record is left pointing at the deleted site.
  await removeHostingDomainRecords(accessToken, platformHost, [providerHost, ...addresses]);
  await removeApexWwwRedirect(accessToken, platformHost);
}

/**
 * Frees a site's platform hostname from a Pages project it used to be published
 * by, so the same hostname can be attached to the site's Worker. Only the
 * platform hostname is released: a customer's own domains are left where they
 * are, and a site that never had a Pages project is a no-op.
 */
export async function releasePlatformHostnameFromPages(
  accessToken: string,
  env: { AFU_HOSTING_CNAME_DOMAIN?: string },
  accountId: string,
  providerProjectName: string,
  platformHostname?: string | null,
): Promise<void> {
  const providerHost = normalizeTarget(`${providerProjectName}.pages.dev`);
  const platformHost = normalizeTarget(platformHostingTarget(env, providerProjectName, platformHostname));
  let domains: Array<{ name: string }>;
  try {
    domains = await listPagesDomains(accessToken, accountId, providerProjectName);
  } catch {
    return;
  }
  if (!domains.some(domain => normalizeTarget(domain.name ?? "") === platformHost)) return;
  const addresses = await resolvePlatformAddresses(platformHost).catch(() => []);
  await deletePagesDomain(accessToken, accountId, providerProjectName, platformHost).catch(() => {});
  await removeHostingDomainRecords(accessToken, platformHost, [providerHost, ...addresses]);
}
