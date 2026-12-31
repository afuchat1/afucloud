import { Hono } from "hono";
import { buildDnsRecordPayload, cloudflareApi, CloudflareRequestError } from "@workspace/cloudflare-integration";
import {
  afuCreateRecord,
  afuDeleteZone,
  afuEnsureZone,
  afuListRecords,
  afuNameservers,
  afuZone,
} from "@workspace/afucloud-dns";
import type { Env, AuthVariables } from "../types";
import { createDbClient } from "../lib/db";
import { cloudflarePlatformAccountId, getCloudflarePlatformAccessToken } from "../lib/cloudflare-account-token";
import { lookupNameservers, providerFromNameservers } from "../lib/domain-provider";
import { enqueueDomainEmail } from "../lib/email-outbox";
import { requireAccountAuth, requireAuth } from "../middleware/auth";

const domains = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
const DEFAULT_CUSTOM_HOSTNAME_TARGET = "verify.afuchat.com";
const DNS_LOOKUP_TIMEOUT_MS = 5_000;
const HTTPS_CHECK_TIMEOUT_MS = 5_000;

domains.use("*", requireAuth, requireAccountAuth);

function normalizeDomain(input: string): string {
  const value = input.trim();
  if (!value || value.length > 2_048) return "";

  const withoutScheme = value.replace(/^https?:\/\//i, "");
  const authority = withoutScheme.split(/[/?#]/, 1)[0] ?? "";
  const suffix = withoutScheme.slice(authority.length);
  if (!authority || authority.includes("@") || authority.includes(":") || (suffix && suffix !== "/")) return "";

  try {
    return new URL(`https://${authority}`).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
}

function isRootDomain(domain: string): boolean {
  if (domain.length > 253) return false;
  const labels = domain.split(".");
  return labels.length >= 2 &&
    !labels.every(label => /^\d+$/.test(label)) &&
    (labels.at(-1)?.length ?? 0) >= 2 &&
    labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

function normalizeDnsName(name: string): string {
  return name.trim().toLowerCase().replace(/\.+$/, "");
}

function normalizeTxt(value: string): string {
  return value.replace(/"\s*"/g, "").replace(/^"|"$/g, "").replace(/\\"/g, '"');
}

type PlatformZone = { id: string; name: string };

/**
 * The AfuCloud-owned DNS zone for a domain. Zones in the platform account are
 * the ones AfuCloud can configure without asking the customer for anything.
 */
async function findPlatformZone(env: Env, hostname: string): Promise<PlatformZone | null> {
  const token = getCloudflarePlatformAccessToken(env);
  const accountId = cloudflarePlatformAccountId(env);
  const result = await cloudflareApi<PlatformZone[]>(
    token,
    `zones?name=${encodeURIComponent(hostname)}&account.id=${accountId}&per_page=50&page=1`,
  );
  return (result.result ?? []).find(zone => zone.name.toLowerCase() === hostname.toLowerCase()) ?? null;
}

async function createPlatformZone(token: string, accountId: string, hostname: string): Promise<PlatformZone> {
  const created = await cloudflareApi<PlatformZone>(token, "zones", {
    method: "POST",
    body: JSON.stringify({ name: hostname, account: { id: accountId }, type: "full", jump_start: false }),
  });
  if (!created.result?.id) throw new CloudflareRequestError("AfuCloud could not create a DNS zone for this domain", 502);
  return created.result;
}

/** True when AfuCloud registered the domain, so its DNS belongs to AfuCloud. */
async function registeredThroughAfuCloud(db: ReturnType<typeof createDbClient>, userId: string, hostname: string) {
  try {
    const orders = await db.getDomainRegistrationOrders(userId);
    return orders.some(order =>
      String(order.hostname ?? "").toLowerCase() === hostname && order.status === "registered",
    );
  } catch {
    return false;
  }
}

function customHostnameTarget(env: Env): string {
  const target = normalizeDnsName(env.AFU_CUSTOM_HOSTNAME_TARGET ?? DEFAULT_CUSTOM_HOSTNAME_TARGET);
  const labels = target.split(".");
  if (
    !target.endsWith(".afuchat.com") ||
    target.length > 253 ||
    labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  ) {
    throw new Error("AFU_CUSTOM_HOSTNAME_TARGET must use the afuchat.com service domain");
  }
  return target;
}

function apiHostname(hostname: any, env: Env) {
  return {
    id: hostname.id,
    hostname: hostname.hostname,
    service: hostname.service,
    serviceId: hostname.service_id ?? null,
    status: hostname.status,
    sslStatus: hostname.ssl_status,
    dnsStatus: hostname.dns_status,
    dnsRecord: {
      type: "CNAME",
      name: hostname.hostname,
      value: customHostnameTarget(env),
    },
    createdAt: hostname.created_at,
  };
}

function apiDomain(domain: any, hostnames: any[], env: Env) {
  return {
    id: domain.id,
    hostname: domain.hostname,
    verificationStatus: domain.verification_status,
    sslStatus: domain.ssl_status,
    dnsStatus: domain.dns_status,
    verifiedAt: domain.verified_at ?? null,
    dnsRecord: {
      type: "TXT",
      name: "_afu-verification",
      fqdn: `_afu-verification.${domain.hostname}`,
      value: domain.verification_token,
    },
    hostnames: hostnames.map(hostname => apiHostname(hostname, env)),
    createdAt: domain.created_at,
  };
}

async function resolveTxt(name: string): Promise<string[]> {
  const url = new URL("https://cloudflare-dns.com/dns-query");
  url.searchParams.set("name", name);
  url.searchParams.set("type", "TXT");
  const response = await fetch(url, {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(DNS_LOOKUP_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("DNS lookup failed");
  const dns = await response.json() as { Answer?: Array<{ data?: string }> };
  return (dns.Answer ?? []).map(answer => (answer.data ?? "")
    .replace(/"\s*"/g, "")
    .replace(/^"|"$/g, "")
    .replace(/\\"/g, '"'));
}

async function resolveCname(name: string): Promise<string[]> {
  const url = new URL("https://cloudflare-dns.com/dns-query");
  url.searchParams.set("name", name);
  url.searchParams.set("type", "CNAME");
  const response = await fetch(url, {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(DNS_LOOKUP_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("DNS lookup failed");
  const dns = await response.json() as { Answer?: Array<{ data?: string }> };
  return (dns.Answer ?? []).map(answer => normalizeDnsName(answer.data ?? ""));
}

async function hasValidHttpsCertificate(hostname: string): Promise<boolean> {
  try {
    const response = await fetch(`https://${hostname}/`, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(HTTPS_CHECK_TIMEOUT_MS),
    });
    return response.status < 500 && response.status !== 421;
  } catch {
    return false;
  }
}

async function domainResponse(db: ReturnType<typeof createDbClient>, id: string, userId: string, env: Env) {
  const domain = await db.getDomain(id, userId);
  if (!domain) return null;
  return apiDomain(domain, await db.getHostnames(id, userId), env);
}

domains.get("/", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const list = await db.getDomains(c.get("userId"));
  return c.json(await Promise.all(list.map(domain => domainResponse(db, domain.id, c.get("userId"), c.env))));
});

domains.post("/", requireAuth, async (c) => {
  const { hostname: rawHostname } = await c.req.json().catch(() => ({}));
  const hostname = normalizeDomain(String(rawHostname ?? ""));
  if (!isRootDomain(hostname)) return c.json({ error: "Enter a valid root domain, such as example.com" }, 400);
  const db = createDbClient(c.env);
  const existing = (await db.getDomains(c.get("userId"))).find(domain => domain.hostname === hostname);
  if (existing) return c.json({ error: "That domain is already connected to your account" }, 409);
  const domain = await db.createDomain({
    user_id: c.get("userId"),
    hostname,
    verification_token: `afu_verify_${crypto.randomUUID().replace(/-/g, "")}`,
  });
  // AfuCloud DNS takes the zone straight away, so the domain page can show the
  // AfuCloud nameservers the customer points their registrar at.
  await afuEnsureZone(c.env, hostname, [{
    type: "TXT",
    name: `_afu-verification.${hostname}`,
    content: domain.verification_token,
    ttl: 1,
  }]).catch(() => null);
  return c.json(apiDomain(domain, [], c.env), 201);
});

domains.post("/:id/verify", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const domain = await db.getDomain(c.req.param("id"), c.get("userId"));
  if (!domain) return c.json({ error: "Domain not found" }, 404);
  let values: string[];
  try {
    values = await resolveTxt(`_afu-verification.${domain.hostname}`);
  } catch {
    return c.json({ error: "DNS verification service is temporarily unavailable" }, 502);
  }
  if (!values.includes(domain.verification_token)) {
    return c.json({
      error: "Verification record not found",
      dnsRecord: { type: "TXT", name: "_afu-verification", fqdn: `_afu-verification.${domain.hostname}`, value: domain.verification_token },
    }, 422);
  }
  const updated = await db.updateDomain(domain.id, c.get("userId"), {
    verification_status: "verified",
    ssl_status: "pending",
    dns_status: "configured",
    verified_at: new Date().toISOString(),
  });
  if (updated) {
    try {
      await enqueueDomainEmail(
        db,
        c.get("userId"),
        domain.hostname,
        "domain_verified",
        `domain-verified:${domain.id}`,
      );
    } catch {
      console.error("[AfuCloud Email] domain verification message could not be queued");
    }
  }
  return c.json(apiDomain(updated, await db.getHostnames(domain.id, c.get("userId")), c.env));
});

/**
 * Where this domain's DNS lives, so the dashboard offers the right next step:
 * one click inside AfuCloud, a Cloudflare authorization, or manual records.
 */
domains.get("/:id/provider", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const domain = await db.getDomain(c.req.param("id"), c.get("userId"));
  if (!domain) return c.json({ error: "Domain not found" }, 404);
  const hostname = String(domain.hostname).toLowerCase();

  const purchased = await registeredThroughAfuCloud(db, c.get("userId"), hostname);
  // A zone on AfuCloud's own nameservers is the platform's DNS, so it is
  // reported first and its nameservers are the ones the customer sets at their
  // registrar.
  // Every domain connected to AfuCloud gets its zone on our own nameservers,
  // including domains connected before AfuCloud ran its own DNS.
  const afu = await afuEnsureZone(c.env, hostname, [{
    type: "TXT",
    name: `_afu-verification.${hostname}`,
    content: domain.verification_token,
    ttl: 1,
  }]).catch(error => {
    console.warn(JSON.stringify({
      event: "afucloud.dns.zone_provision_failed",
      hostname,
      message: error instanceof Error ? error.message : String(error),
    }));
    return null;
  });
  if (afu) {
    return c.json({
      provider: "afucloud",
      providerName: "AfuCloud DNS",
      nameservers: afuNameservers(c.env),
      assignedNameservers: afuNameservers(c.env),
      purchased,
      managed: true,
      canAutoConfigure: true,
    });
  }
  let zone: PlatformZone | null = null;
  try {
    zone = await findPlatformZone(c.env, hostname);
  } catch {
    zone = null;
  }
  if (purchased || zone) {
    return c.json({
      provider: "afucloud",
      providerName: "AfuCloud DNS",
      nameservers: [],
      purchased,
      managed: Boolean(zone),
      canAutoConfigure: true,
    });
  }

  let nameservers: string[] = [];
  try {
    nameservers = await lookupNameservers(hostname);
  } catch {
    nameservers = [];
  }
  const info = providerFromNameservers(nameservers);
  return c.json({
    provider: info.kind,
    providerName: info.name,
    nameservers: info.nameservers,
    assignedNameservers: afuNameservers(c.env),
    purchased,
    managed: false,
    canAutoConfigure: info.kind === "cloudflare",
  });
});

/**
 * One-click DNS for a domain AfuCloud holds: the ownership record is written in
 * AfuCloud's own zone, so the customer never leaves the platform.
 */
domains.post("/:id/configure", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const userId = c.get("userId");
  const domain = await db.getDomain(c.req.param("id"), userId);
  if (!domain) return c.json({ error: "Domain not found" }, 404);
  const hostname = String(domain.hostname).toLowerCase();

  // AfuCloud DNS holds this zone itself, so the ownership record is written
  // straight into our own nameservers.
  const afu = await afuZone(c.env, hostname).catch(() => null);
  if (afu) {
    const recordName = `_afu-verification.${hostname}`;
    try {
      const existing = (await afuListRecords(c.env, afu)).find(record =>
        record.type === "TXT" &&
        record.name.toLowerCase() === recordName.toLowerCase() &&
        normalizeTxt(record.content) === domain.verification_token,
      );
      if (!existing) {
        await afuCreateRecord(c.env, afu, {
          type: "TXT",
          name: recordName,
          content: domain.verification_token,
          ttl: 1,
        });
      }
      const updated = domain.verification_status === "verified" ? domain : await db.updateDomain(domain.id, userId, {
        verification_status: "verified",
        ssl_status: "pending",
        dns_status: "configured",
        verified_at: new Date().toISOString(),
      });
      if (updated && domain.verification_status !== "verified") {
        try {
          await enqueueDomainEmail(db, userId, domain.hostname, "domain_verified", `domain-verified:${domain.id}`);
        } catch {
          console.error("[AfuCloud Email] domain verification message could not be queued");
        }
      }
      return c.json({
        domain: await domainResponse(db, domain.id, userId, c.env),
        zone: { id: afu.id, name: afu.name },
        created: !existing,
        message: existing
          ? "AfuCloud DNS already holds this domain's ownership record."
          : "AfuCloud DNS holds this domain and added the ownership record.",
      });
    } catch (error) {
      return c.json({
        error: error instanceof Error ? error.message : "AfuCloud DNS could not configure this domain.",
      }, 502);
    }
  }

  try {
    const token = getCloudflarePlatformAccessToken(c.env);
    const accountId = cloudflarePlatformAccountId(c.env);
    const zone = (await findPlatformZone(c.env, hostname)) ?? (await createPlatformZone(token, accountId, hostname));

    const recordName = `_afu-verification.${hostname}`;
    const existing = await cloudflareApi<Array<{ id: string; content: string }>>(
      token,
      `zones/${zone.id}/dns_records?name=${encodeURIComponent(recordName)}&type=TXT&per_page=100`,
    );
    const configured = (existing.result ?? []).some(record => normalizeTxt(record.content) === domain.verification_token);
    if (!configured) {
      await cloudflareApi(token, `zones/${zone.id}/dns_records`, {
        method: "POST",
        body: JSON.stringify(buildDnsRecordPayload({
          type: "TXT",
          name: "_afu-verification",
          content: domain.verification_token,
          ttl: 1,
          proxied: false,
        }, zone.name)),
      });
    }

    const updated = domain.verification_status === "verified" ? domain : await db.updateDomain(domain.id, userId, {
      verification_status: "verified",
      ssl_status: "pending",
      dns_status: "configured",
      verified_at: new Date().toISOString(),
    });
    if (updated && domain.verification_status !== "verified") {
      try {
        await enqueueDomainEmail(db, userId, domain.hostname, "domain_verified", `domain-verified:${domain.id}`);
      } catch {
        console.error("[AfuCloud Email] domain verification message could not be queued");
      }
    }

    return c.json({
      domain: await domainResponse(db, domain.id, userId, c.env),
      zone: { id: zone.id, name: zone.name },
      created: !configured,
      message: configured
        ? "AfuCloud already points this domain's DNS at your account."
        : "AfuCloud configured this domain's DNS. No action is needed at your provider.",
    });
  } catch (error) {
    // Cloudflare refuses the write when the platform credential holds Zone:Read
    // but not DNS:Edit. That is not a transient failure, so name it and point at
    // the manual record instead of asking the person to try again.
    if (error instanceof CloudflareRequestError && (error.status === 401 || error.status === 403)) {
      console.error(JSON.stringify({
        event: "cloudflare.dns.platform_credential_denied",
        stage: "zone_record_write",
        hostname,
        status: error.status,
        required_scopes: ["Zone:Read", "DNS:Read", "DNS:Edit"],
      }));
      return c.json({
        error: `AfuCloud's DNS credential cannot change records for ${hostname}. Add the TXT record shown on this page at your DNS provider, or connect Cloudflare and try again.`,
      }, 502);
    }
    const message = error instanceof CloudflareRequestError && error.status === 503
      ? error.message
      : "AfuCloud could not configure this domain's DNS. Add the record manually and check again.";
    return c.json({ error: message }, 502);
  }
});

domains.get("/:id", requireAuth, async (c) => {
  const result = await domainResponse(createDbClient(c.env), c.req.param("id"), c.get("userId"), c.env);
  return result ? c.json(result) : c.json({ error: "Domain not found" }, 404);
});

domains.post("/:id/hostnames", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const domain = await db.getDomain(c.req.param("id"), c.get("userId"));
  if (!domain) return c.json({ error: "Domain not found" }, 404);
  if (domain.verification_status !== "verified") return c.json({ error: "Verify the root domain before adding hostnames" }, 409);
  const body = await c.req.json().catch(() => ({}));
  const label = String(body.label ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
    return c.json({ error: "Enter a valid hostname label, such as cdn or www" }, 400);
  }
  const hostname = `${label}.${domain.hostname}`;
  const existing = (await db.getHostnames(domain.id, c.get("userId"))).find(item => item.hostname === hostname);
  if (existing) return c.json({ error: "That hostname already exists" }, 409);
  const created = await db.createHostname({
    domain_id: domain.id,
    user_id: c.get("userId"),
    hostname,
    service: String(body.service ?? "unconnected"),
  });
  return c.json(apiHostname(created, c.env), 201);
});

domains.post("/:domainId/hostnames/:hostnameId/verify", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const domain = await db.getDomain(c.req.param("domainId"), c.get("userId"));
  if (!domain) return c.json({ error: "Domain not found" }, 404);
  const hostname = await db.getHostname(c.req.param("hostnameId"), domain.id, c.get("userId"));
  if (!hostname) return c.json({ error: "Hostname not found" }, 404);
  let values: string[];
  try {
    values = await resolveCname(hostname.hostname);
  } catch {
    return c.json({ error: "DNS verification service is temporarily unavailable" }, 502);
  }
  const expected = customHostnameTarget(c.env);
  if (!values.some(value => normalizeDnsName(value) === expected)) {
    await db.updateHostname(hostname.id, c.get("userId"), {
      status: "pending",
      ssl_status: "pending",
      dns_status: "pending",
    });
    return c.json({ error: "CNAME record not found", dnsRecord: { type: "CNAME", name: hostname.hostname, value: expected } }, 422);
  }
  const sslActive = await hasValidHttpsCertificate(hostname.hostname);
  const updated = await db.updateHostname(hostname.id, c.get("userId"), {
    status: sslActive ? "active" : "pending",
    ssl_status: sslActive ? "active" : "pending",
    dns_status: "configured",
  });
  return c.json(apiHostname(updated, c.env));
});

domains.patch("/:domainId/hostnames/:hostnameId", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const domain = await db.getDomain(c.req.param("domainId"), c.get("userId"));
  if (!domain) return c.json({ error: "Domain not found" }, 404);
  const hostname = await db.getHostname(c.req.param("hostnameId"), domain.id, c.get("userId"));
  if (!hostname) return c.json({ error: "Hostname not found" }, 404);
  const body = await c.req.json().catch(() => ({}));
  const updates: Record<string, unknown> = {};
  if (body.service !== undefined) updates.service = body.service;
  if (body.serviceId !== undefined) updates.service_id = body.serviceId || null;
  const updated = await db.updateHostname(hostname.id, c.get("userId"), updates);
  return c.json(apiHostname(updated, c.env));
});

domains.delete("/:domainId/hostnames/:hostnameId", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const domain = await db.getDomain(c.req.param("domainId"), c.get("userId"));
  if (!domain) return c.json({ error: "Domain not found" }, 404);
  const hostname = await db.getHostname(c.req.param("hostnameId"), domain.id, c.get("userId"));
  if (!hostname) return c.json({ error: "Hostname not found" }, 404);
  await db.deleteHostname(hostname.id, domain.id, c.get("userId"));
  return c.json({ message: "Hostname removed" });
});

domains.delete("/:id", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const domain = await db.getDomain(c.req.param("id"), c.get("userId"));
  if (!domain) return c.json({ error: "Domain not found" }, 404);
  const hostnames = await db.getHostnames(domain.id, c.get("userId"));
  const containers = await db.getStorageContainers(c.get("organizationId")!);
  if (containers.some(container => hostnames.some(hostname => hostname.id === container.cdn_hostname_id))) {
    return c.json({ error: "Disconnect this domain from its storage containers before removing it" }, 409);
  }
  await db.deleteDomain(domain.id, c.get("userId"));
  // AfuCloud answered for this domain, so the zone goes with it.
  await afuDeleteZone(c.env, domain.hostname).catch(() => null);
  return c.json({ message: "Domain removed" });
});

export default domains;