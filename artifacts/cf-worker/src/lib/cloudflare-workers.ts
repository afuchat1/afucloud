import {
  CloudflareRequestError,
  cloudflareApi,
} from "@workspace/cloudflare-integration";
import {
  hostingCnameDomain,
  platformHostingTarget,
  removeApexWwwRedirect,
  removeHostingDomainRecords,
  resolvePlatformAddresses,
} from "./hosting-dns";

/**
 * Worker runtime support. A server-rendered site (TanStack Start) is deployed as
 * a Cloudflare Worker instead of a Pages project, so its hostnames are attached
 * through the Workers custom-domain API rather than Pages domains.
 */

export interface WorkerDomain {
  id?: string;
  zone_id?: string;
  zone_name?: string;
  hostname: string;
  service?: string;
  environment?: string;
}

function assertAccountId(accountId: string): string {
  if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error("Invalid account identifier");
  return accountId;
}

function assertWorkerName(workerName: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(workerName)) {
    throw new Error("Invalid site identifier");
  }
  return workerName;
}

function assertWorkerDomainId(domainId: string): string {
  if (!/^[a-z0-9-]{1,64}$/i.test(domainId)) throw new Error("Invalid Worker domain identifier");
  return domainId;
}

async function zoneIdFor(accessToken: string, zoneName: string): Promise<string> {
  const result = await cloudflareApi<Array<{ id?: string; name?: string }>>(
    accessToken,
    `zones?name=${encodeURIComponent(zoneName)}&per_page=50&page=1`,
  );
  const zone = (result.result ?? []).find(
    item => (item.name ?? "").toLowerCase() === zoneName.toLowerCase(),
  );
  if (!zone?.id) {
    throw new CloudflareRequestError(`${zoneName} is not in a reachable zone`, 404);
  }
  return zone.id;
}

export async function listWorkerDomains(
  accessToken: string,
  accountId: string,
  service: string,
): Promise<WorkerDomain[]> {
  const result = await cloudflareApi<WorkerDomain[]>(
    accessToken,
    `accounts/${assertAccountId(accountId)}/workers/domains?service=${encodeURIComponent(assertWorkerName(service))}`,
  );
  return result.result ?? [];
}

/**
 * Attaches a hostname to a deployed Worker. Cloudflare creates the DNS record
 * itself for a Worker custom domain, so nothing else has to point at it.
 */
export async function attachWorkerDomain(
  accessToken: string,
  accountId: string,
  input: { hostname: string; service: string; zoneName?: string },
): Promise<WorkerDomain> {
  const zoneName = (input.zoneName ?? hostingCnameDomain({})).toLowerCase();
  const zoneId = await zoneIdFor(accessToken, zoneName);
  const result = await cloudflareApi<WorkerDomain>(
    accessToken,
    `accounts/${assertAccountId(accountId)}/workers/domains`,
    {
      method: "PUT",
      body: JSON.stringify({
        zone_id: zoneId,
        hostname: input.hostname.toLowerCase(),
        service: assertWorkerName(input.service),
        environment: "production",
      }),
    },
  );
  return result.result ?? { hostname: input.hostname };
}

export async function detachWorkerDomain(
  accessToken: string,
  accountId: string,
  domainId: string,
): Promise<void> {
  await cloudflareApi<unknown>(
    accessToken,
    `accounts/${assertAccountId(accountId)}/workers/domains/${assertWorkerDomainId(domainId)}`,
    { method: "DELETE" },
  );
}

export async function deleteWorkerScript(
  accessToken: string,
  accountId: string,
  workerName: string,
): Promise<void> {
  await cloudflareApi<unknown>(
    accessToken,
    `accounts/${assertAccountId(accountId)}/workers/scripts/${assertWorkerName(workerName)}`,
    { method: "DELETE" },
  );
}

/**
 * Clears a Worker site out of the account: every hostname is detached and its
 * DNS records removed, so no domain is left aimed at a site that is gone.
 */
export async function detachWorkerHostedSiteDomains(
  accessToken: string,
  env: { AFU_HOSTING_CNAME_DOMAIN?: string },
  accountId: string,
  workerName: string,
  platformHostname?: string | null,
): Promise<void> {
  const platformHost = platformHostingTarget(env, workerName, platformHostname).toLowerCase();
  const addresses = await resolvePlatformAddresses(platformHost).catch(() => []);
  const domains = await listWorkerDomains(accessToken, accountId, workerName).catch(() => []);
  for (const domain of domains) {
    const hostname = (domain.hostname ?? "").toLowerCase();
    if (!hostname) continue;
    if (domain.id) await detachWorkerDomain(accessToken, accountId, domain.id).catch(() => {});
    const targets = hostname === platformHost ? [platformHost] : [platformHost, ...addresses];
    await removeHostingDomainRecords(accessToken, hostname, targets).catch(() => {});
    await removeApexWwwRedirect(accessToken, hostname).catch(() => {});
  }
  await removeHostingDomainRecords(accessToken, platformHost, addresses).catch(() => {});
  await removeApexWwwRedirect(accessToken, platformHost).catch(() => {});
}

/** Removes a hostname from a Worker by name, ignoring one that is not attached. */
export async function detachWorkerHostname(
  accessToken: string,
  accountId: string,
  service: string,
  hostname: string,
): Promise<void> {
  const domains = await listWorkerDomains(accessToken, accountId, service).catch(() => []);
  const match = domains.find(item => item.hostname?.toLowerCase() === hostname.toLowerCase());
  if (match?.id) await detachWorkerDomain(accessToken, accountId, match.id);
}

/**
 * Gives a Worker site the same platform-owned hostname a static site gets, so
 * the dashboard and customer DNS point at AfuCloud either way. Best-effort: the
 * Worker's own workers.dev hostname keeps the site reachable when the platform
 * zone cannot be attached.
 */
export async function ensureWorkerPlatformHostname(
  accessToken: string,
  env: { AFU_HOSTING_CNAME_DOMAIN?: string },
  accountId: string,
  workerName: string,
  platformHostname?: string | null,
): Promise<string | null> {
  const target = platformHostingTarget(env, workerName, platformHostname);
  try {
    const domains = await listWorkerDomains(accessToken, accountId, workerName);
    if (domains.some(item => item.hostname?.toLowerCase() === target)) return target;
    await attachWorkerDomain(accessToken, accountId, {
      hostname: target,
      service: workerName,
      zoneName: hostingCnameDomain(env),
    });
    return target;
  } catch {
    return null;
  }
}
