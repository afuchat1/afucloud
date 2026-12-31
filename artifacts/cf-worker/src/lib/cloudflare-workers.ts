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
import { PAUSED_PAGE_RETRY_AFTER, PAUSED_PAGE_STATUS } from "./paused-page";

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

/** A deployment of a Worker script, as Cloudflare records each upload. */
export interface WorkerDeployment {
  id?: string;
  created_on?: string;
  versions?: Array<{ version_id?: string; percentage?: number }>;
}

/**
 * The paused page as a Worker module: every request to every hostname of the
 * site answers with the page, whatever path was asked for. A paused site is
 * temporarily unavailable, so it answers 503 with a retry hint instead of 200 —
 * and is kept out of search results — while never saying why it stopped.
 */
export function pausedPageWorkerSource(html: string): string {
  return `const PAGE = ${JSON.stringify(html)};

export default {
  fetch() {
    return new Response(PAGE, {
      status: ${PAUSED_PAGE_STATUS},
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": "${PAUSED_PAGE_RETRY_AFTER}",
        "x-robots-tag": "noindex, nofollow",
      },
    });
  },
};
`;
}

/**
 * Replaces the code of a Worker site with the paused page. Its hostnames and
 * DNS records stay exactly as they are, so every address of the site answers
 * with the paused page instead of failing, and Cloudflare keeps the version that
 * was live so a resume can deploy it again.
 */
export async function uploadPausedWorkerPage(
  accessToken: string,
  accountId: string,
  workerName: string,
  html: string,
): Promise<void> {
  const name = assertWorkerName(workerName);
  const form = new FormData();
  form.append(
    "metadata",
    new Blob(
      [JSON.stringify({
        main_module: "worker.js",
        compatibility_date: "2024-11-01",
        // The live version's static assets are deliberately not kept: Cloudflare
        // answers a request that matches an asset without running the Worker, so
        // keeping them would keep serving the site's own pages.
        keep_assets: false,
      })],
      { type: "application/json" },
    ),
  );
  form.append(
    "worker.js",
    new Blob([pausedPageWorkerSource(html)], { type: "application/javascript+module" }),
    "worker.js",
  );
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${assertAccountId(accountId)}/workers/scripts/${name}`,
    {
      method: "PUT",
      headers: { authorization: `Bearer ${accessToken}` },
      body: form,
    },
  );
  const envelope = await response.json().catch(() => ({})) as {
    success?: boolean;
    errors?: Array<{ message?: string }>;
  };
  if (!response.ok || envelope.success !== true) {
    throw new CloudflareRequestError(
      envelope.errors?.find(error => error.message)?.message || "Cloudflare rejected the paused page",
      response.status || 502,
    );
  }
}

/** The deployments of a Worker script, newest first. */
export async function listWorkerDeployments(
  accessToken: string,
  accountId: string,
  workerName: string,
  perPage = 10,
): Promise<WorkerDeployment[]> {
  const result = await cloudflareApi<{ deployments?: WorkerDeployment[] }>(
    accessToken,
    `accounts/${assertAccountId(accountId)}/workers/scripts/${assertWorkerName(workerName)}/deployments?per_page=${perPage}`,
  );
  return result.result?.deployments ?? [];
}

/**
 * The version the Worker serves right now, so a pause can put exactly that one
 * back on resume whatever else is uploaded in the meantime.
 */
export async function currentWorkerVersionId(
  accessToken: string,
  accountId: string,
  workerName: string,
): Promise<string | null> {
  const deployments = await listWorkerDeployments(accessToken, accountId, workerName, 1);
  return deployments[0]?.versions?.find(version => version.version_id)?.version_id ?? null;
}

/** Puts a version of the Worker back in front of every request. */
export async function deployWorkerVersion(
  accessToken: string,
  accountId: string,
  workerName: string,
  versionId: string,
): Promise<void> {
  if (!/^[a-f0-9-]{36}$/i.test(versionId)) throw new Error("Invalid Worker version identifier");
  await cloudflareApi<unknown>(
    accessToken,
    `accounts/${assertAccountId(accountId)}/workers/scripts/${assertWorkerName(workerName)}/deployments`,
    {
      method: "POST",
      body: JSON.stringify({ strategy: "percentage", versions: [{ version_id: versionId, percentage: 100 }] }),
    },
  );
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
