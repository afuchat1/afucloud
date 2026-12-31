/**
 * AfuCloud's own authoritative DNS.
 *
 * Zones live on the AfuCloud nameservers (PowerDNS on the AfuCloud VPS), not in
 * a third-party account, so a customer who buys a domain on AfuCloud keeps its
 * DNS inside the platform and can still point subdomains at other providers
 * with their own NS records.
 *
 * The dashboard talks in the same record shape the Cloudflare path returns, so
 * the two backends stay interchangeable: `{ id, type, name, content, ttl,
 * proxied, priority, comment }`.
 */

export interface AfuDnsEnvironment {
  AFU_DNS_API_URL?: string;
  AFU_DNS_API_KEY?: string;
  AFU_DNS_NAMESERVERS?: string;
}

export interface AfuDnsSettings {
  apiUrl: string;
  apiKey: string;
  nameservers: string[];
}

export interface AfuZone {
  id: string;
  name: string;
  status: string;
}

export interface AfuDnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied: boolean | null;
  priority: number | null;
  comment: string | null;
  tags: string[];
  created_on: string | null;
  modified_on: string | null;
}

export interface AfuDnsRecordInput {
  type: string;
  name: string;
  content: string;
  ttl?: number;
  priority?: number | null;
}

export class AfuDnsError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "AfuDnsError";
    this.status = status;
  }
}

/** The nameservers AfuCloud hands every customer who buys or connects a domain. */
export const DEFAULT_AFU_NAMESERVERS = ["ns1.afuchat.com", "ns2.afuchat.com"];

const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_TTL = 3600;
/** Automatic SOA and DNSSEC records PowerDNS maintains for us. */
const HIDDEN_TYPES = new Set(["SOA", "RRSIG", "NSEC", "NSEC3", "NSEC3PARAM", "DNSKEY", "CDNSKEY", "CDS"]);

export function afuNameservers(env: AfuDnsEnvironment): string[] {
  const configured = (env.AFU_DNS_NAMESERVERS ?? "")
    .split(",")
    .map(value => value.trim().toLowerCase().replace(/\.$/, ""))
    .filter(value => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value));
  return configured.length ? configured : [...DEFAULT_AFU_NAMESERVERS];
}

export function afuDnsSettings(env: AfuDnsEnvironment): AfuDnsSettings | null {
  const apiUrl = (env.AFU_DNS_API_URL ?? "").trim().replace(/\/+$/, "");
  const apiKey = (env.AFU_DNS_API_KEY ?? "").trim();
  if (!apiUrl || !apiKey) return null;
  return { apiUrl, apiKey, nameservers: afuNameservers(env) };
}

export function afuDnsConfigured(env: AfuDnsEnvironment): boolean {
  return afuDnsSettings(env) !== null;
}

function normalizeHostname(value: string): string {
  return value.trim().toLowerCase().replace(/\.+$/, "");
}

function absolute(value: string): string {
  return `${normalizeHostname(value)}.`;
}

function encodeId(parts: string[]): string {
  const bytes = new TextEncoder().encode(parts.join("|"));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeId(id: string): { name: string; type: string; content: string } | null {
  if (!/^[A-Za-z0-9_-]{8,512}$/.test(id)) return null;
  try {
    const binary = atob(id.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    const [name, type, content] = new TextDecoder().decode(bytes).split("|");
    if (!name || !type) return null;
    return { name, type, content: content ?? "" };
  } catch {
    return null;
  }
}

function stripTrailingDot(value: string): string {
  return value.trim().replace(/\.$/, "");
}

function unquoteTxt(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith('"')) return trimmed;
  return trimmed.replace(/"\s+"/g, "").replace(/^"|"$/g, "").replace(/\\"/g, '"');
}

function quoteTxt(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed;
  return `"${trimmed.replace(/"/g, '\\"')}"`;
}

/** PowerDNS stores the priority inside MX/SRV/URI content, not as its own field. */
export function toZoneContent(input: AfuDnsRecordInput): string {
  const type = input.type.toUpperCase();
  const content = input.content.trim();
  const priority = input.priority ?? null;
  if (type === "MX") return `${priority ?? 0} ${absolute(stripTrailingDot(content))}`;
  if (type === "SRV") {
    const parts = content.split(/\s+/);
    if (parts.length >= 4) {
      const target = parts[3] ?? "";
      return [...parts.slice(0, 3), absolute(stripTrailingDot(target))].join(" ");
    }
    return content;
  }
  if (type === "URI") {
    const withoutPriority = content.replace(/^\d+\s+\d+\s+/, "");
    return `${priority ?? 10} 1 ${withoutPriority.startsWith('"') ? withoutPriority : quoteTxt(withoutPriority)}`;
  }
  if (["CNAME", "NS", "PTR", "DNAME", "ALIAS"].includes(type)) return absolute(stripTrailingDot(content));
  if (type === "TXT") return quoteTxt(content);
  return content;
}

export function fromZoneContent(type: string, content: string): { content: string; priority: number | null } {
  const upper = type.toUpperCase();
  if (upper === "MX") {
    const match = content.trim().match(/^(\d+)\s+(.*)$/);
    if (match) return { content: stripTrailingDot(match[2] ?? ""), priority: Number(match[1]) };
    return { content: stripTrailingDot(content), priority: null };
  }
  if (upper === "SRV") {
    const parts = content.trim().split(/\s+/);
    if (parts.length >= 4) {
      const target = stripTrailingDot(parts[3] ?? "");
      return { content: [...parts.slice(0, 3), target].join(" "), priority: Number(parts[0]) };
    }
    return { content, priority: null };
  }
  if (upper === "URI") {
    const match = content.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (match) return { content: unquoteTxt(match[3] ?? ""), priority: Number(match[1]) };
    return { content, priority: null };
  }
  if (upper === "TXT") return { content: unquoteTxt(content), priority: null };
  if (["CNAME", "NS", "PTR", "DNAME", "ALIAS"].includes(upper)) {
    return { content: stripTrailingDot(content), priority: null };
  }
  return { content: content.trim(), priority: null };
}

interface Rrset {
  name: string;
  type: string;
  ttl: number;
  contents: string[];
}

interface ZoneSnapshot {
  zone: AfuZone;
  rrsets: Map<string, Rrset>;
}

function rrsetKey(name: string, type: string): string {
  return `${normalizeHostname(name)}|${type.toUpperCase()}`;
}

function recordFromValue(rrset: Rrset, content: string): AfuDnsRecord {
  const parsed = fromZoneContent(rrset.type, content);
  const name = normalizeHostname(rrset.name);
  return {
    id: encodeId([name, rrset.type, content]),
    type: rrset.type,
    name,
    content: parsed.content,
    ttl: rrset.ttl || DEFAULT_TTL,
    proxied: null,
    priority: parsed.priority,
    comment: null,
    tags: [],
    created_on: null,
    modified_on: null,
  };
}

async function request(
  settings: AfuDnsSettings,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${settings.apiUrl}${path}`, {
      method: init.method ?? "GET",
      headers: {
        "X-API-Key": settings.apiKey,
        accept: "application/json",
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new AfuDnsError("AfuCloud DNS is unreachable right now. Try again shortly.", 502);
  }
  if (response.status === 404) return null;
  if (response.status === 401 || response.status === 403) {
    throw new AfuDnsError("AfuCloud DNS rejected its own credential. Check the DNS API key.", 503);
  }
  if (response.status === 422) {
    const detail = await response.text().catch(() => "");
    throw new AfuDnsError(detail.includes("already exist")
      ? "That zone already exists on AfuCloud DNS."
      : "AfuCloud DNS rejected that record. Check the name, type and content.", 400);
  }
  if (!response.ok) {
    throw new AfuDnsError("AfuCloud DNS could not complete the request. Try again shortly.", 502);
  }
  if (response.status === 204) return null;
  return response.json().catch(() => null);
}

function parseZone(raw: unknown): ZoneSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const zone = raw as { id?: string; name?: string; kind?: string; rrsets?: unknown[] };
  if (!zone.name) return null;
  const rrsets = new Map<string, Rrset>();
  for (const entry of zone.rrsets ?? []) {
    const rrset = entry as { name?: string; type?: string; ttl?: number; records?: Array<{ content?: string; disabled?: boolean }> };
    if (!rrset.name || !rrset.type) continue;
    const contents = (rrset.records ?? [])
      .filter(record => !record.disabled && typeof record.content === "string")
      .map(record => String(record.content));
    if (!contents.length) continue;
    rrsets.set(rrsetKey(rrset.name, rrset.type), {
      name: normalizeHostname(rrset.name),
      type: rrset.type.toUpperCase(),
      ttl: Number(rrset.ttl) || DEFAULT_TTL,
      contents,
    });
  }
  return {
    zone: {
      id: normalizeHostname(zone.name),
      name: normalizeHostname(zone.name),
      status: "active",
    },
    rrsets,
  };
}

/** The zone AfuCloud DNS holds for a hostname, or null when it holds none. */
export async function afuZone(env: AfuDnsEnvironment, hostname: string): Promise<AfuZone | null> {
  const settings = afuDnsSettings(env);
  if (!settings) return null;
  const name = normalizeHostname(hostname);
  if (!name.includes(".")) return null;
  const raw = await request(settings, `/api/v1/servers/localhost/zones/${encodeURIComponent(absolute(name))}`);
  const parsed = parseZone(raw);
  return parsed ? parsed.zone : null;
}

/** Creates the zone on AfuCloud DNS with our nameservers and any starter records. */
export async function afuCreateZone(
  env: AfuDnsEnvironment,
  hostname: string,
  starterRecords: AfuDnsRecordInput[] = [],
): Promise<AfuZone> {
  const settings = afuDnsSettings(env);
  if (!settings) throw new AfuDnsError("AfuCloud DNS is not configured", 503);
  const name = normalizeHostname(hostname);
  const byKey = new Map<string, Rrset>();
  for (const record of starterRecords) {
    const type = record.type.toUpperCase();
    if (HIDDEN_TYPES.has(type)) continue;
    const recordName = normalizeHostname(record.name);
    const key = rrsetKey(recordName, type);
    const existing = byKey.get(key);
    const content = toZoneContent({ ...record, name: recordName });
    if (existing) existing.contents.push(content);
    else byKey.set(key, { name: recordName, type, ttl: record.ttl && record.ttl > 1 ? record.ttl : DEFAULT_TTL, contents: [content] });
  }
  const raw = await request(settings, "/api/v1/servers/localhost/zones", {
    method: "POST",
    body: {
      name: absolute(name),
      kind: "Native",
      nameservers: settings.nameservers.map(absolute),
      rrsets: [...byKey.values()].map(rrset => ({
        name: absolute(rrset.name),
        type: rrset.type,
        ttl: rrset.ttl,
        changetype: "REPLACE",
        records: rrset.contents.map(content => ({ content, disabled: false })),
      })),
    },
  });
  const parsed = parseZone(raw);
  if (parsed) return parsed.zone;
  const existing = await afuZone(env, name);
  if (existing) return existing;
  throw new AfuDnsError("AfuCloud DNS did not confirm the new zone.", 502);
}

/** Returns the zone, creating it (and its starter records) when AfuCloud holds none yet. */
export async function afuEnsureZone(
  env: AfuDnsEnvironment,
  hostname: string,
  starterRecords: AfuDnsRecordInput[] = [],
): Promise<AfuZone | null> {
  if (!afuDnsConfigured(env)) return null;
  const existing = await afuZone(env, hostname);
  if (existing) {
    if (starterRecords.length) await afuCreateRecords(env, existing, starterRecords).catch(() => null);
    return existing;
  }
  return afuCreateZone(env, hostname, starterRecords);
}

async function readZone(settings: AfuDnsSettings, zone: AfuZone): Promise<ZoneSnapshot> {
  const raw = await request(settings, `/api/v1/servers/localhost/zones/${encodeURIComponent(absolute(zone.name))}`);
  const parsed = parseZone(raw);
  if (!parsed) throw new AfuDnsError(`AfuCloud DNS does not hold the zone ${zone.name}.`, 404);
  return parsed;
}

function patchRrsets(settings: AfuDnsSettings, zone: AfuZone, rrsets: Array<Record<string, unknown>>): Promise<unknown> {
  if (!rrsets.length) return Promise.resolve(null);
  return request(settings, `/api/v1/servers/localhost/zones/${encodeURIComponent(absolute(zone.name))}`, {
    method: "PATCH",
    body: { rrsets },
  });
}

function replaceBody(rrset: Rrset): Record<string, unknown> {
  return {
    name: absolute(rrset.name),
    type: rrset.type,
    ttl: rrset.ttl,
    changetype: "REPLACE",
    records: rrset.contents.map(content => ({ content, disabled: false })),
  };
}

export async function afuListRecords(env: AfuDnsEnvironment, zone: AfuZone): Promise<AfuDnsRecord[]> {
  const settings = afuDnsSettings(env);
  if (!settings) throw new AfuDnsError("AfuCloud DNS is not configured", 503);
  const snapshot = await readZone(settings, zone);
  const records: AfuDnsRecord[] = [];
  for (const rrset of snapshot.rrsets.values()) {
    if (HIDDEN_TYPES.has(rrset.type)) continue;
    for (const content of rrset.contents) records.push(recordFromValue(rrset, content));
  }
  return records.sort((left, right) =>
    left.name.localeCompare(right.name) || left.type.localeCompare(right.type) || left.content.localeCompare(right.content));
}

export async function afuCreateRecord(
  env: AfuDnsEnvironment,
  zone: AfuZone,
  input: AfuDnsRecordInput,
): Promise<AfuDnsRecord> {
  const settings = afuDnsSettings(env);
  if (!settings) throw new AfuDnsError("AfuCloud DNS is not configured", 503);
  const type = input.type.toUpperCase();
  if (HIDDEN_TYPES.has(type)) throw new AfuDnsError(`${type} records are managed by AfuCloud DNS`, 400);
  const name = normalizeHostname(input.name);
  if (name !== zone.name && !name.endsWith(`.${zone.name}`)) {
    throw new AfuDnsError(`Records must sit inside ${zone.name}`, 400);
  }
  const snapshot = await readZone(settings, zone);
  const content = toZoneContent({ ...input, name, type });
  const key = rrsetKey(name, type);
  const existing = snapshot.rrsets.get(key);
  const rrset: Rrset = existing
    ? { ...existing, contents: [...new Set([...existing.contents, content])] }
    : { name, type, ttl: input.ttl && input.ttl > 1 ? input.ttl : DEFAULT_TTL, contents: [content] };
  await patchRrsets(settings, zone, [replaceBody(rrset)]);
  return recordFromValue(rrset, content);
}

export async function afuCreateRecords(
  env: AfuDnsEnvironment,
  zone: AfuZone,
  inputs: AfuDnsRecordInput[],
): Promise<void> {
  for (const input of inputs) await afuCreateRecord(env, zone, input).catch(() => null);
}

export async function afuUpdateRecord(
  env: AfuDnsEnvironment,
  zone: AfuZone,
  recordId: string,
  input: AfuDnsRecordInput,
): Promise<AfuDnsRecord> {
  const settings = afuDnsSettings(env);
  if (!settings) throw new AfuDnsError("AfuCloud DNS is not configured", 503);
  const current = decodeId(recordId);
  if (!current) throw new AfuDnsError("Invalid DNS record identifier", 400);
  const type = input.type.toUpperCase();
  const name = normalizeHostname(input.name);
  if (HIDDEN_TYPES.has(type)) throw new AfuDnsError(`${type} records are managed by AfuCloud DNS`, 400);
  if (name !== zone.name && !name.endsWith(`.${zone.name}`)) {
    throw new AfuDnsError(`Records must sit inside ${zone.name}`, 400);
  }

  const snapshot = await readZone(settings, zone);
  const oldKey = rrsetKey(current.name, current.type);
  const oldRrset = snapshot.rrsets.get(oldKey);
  if (!oldRrset || !oldRrset.contents.includes(current.content)) {
    throw new AfuDnsError("DNS record not found in this zone", 404);
  }

  const content = toZoneContent({ ...input, name, type });
  const newKey = rrsetKey(name, type);
  const changes: Array<Record<string, unknown>> = [];

  if (newKey === oldKey) {
    const contents = [...new Set(oldRrset.contents.map(value => (value === current.content ? content : value)))];
    const rrset: Rrset = { ...oldRrset, ttl: input.ttl && input.ttl > 1 ? input.ttl : oldRrset.ttl, contents };
    changes.push(replaceBody(rrset));
    await patchRrsets(settings, zone, changes);
    return recordFromValue(rrset, content);
  }

  const remaining = oldRrset.contents.filter(value => value !== current.content);
  if (remaining.length) changes.push(replaceBody({ ...oldRrset, contents: remaining }));
  else changes.push({ name: absolute(oldRrset.name), type: oldRrset.type, changetype: "DELETE" });

  const target = snapshot.rrsets.get(newKey);
  const targetContents = [...new Set([...(target?.contents ?? []), content])];
  const targetRrset: Rrset = {
    name,
    type,
    ttl: input.ttl && input.ttl > 1 ? input.ttl : (target?.ttl ?? DEFAULT_TTL),
    contents: targetContents,
  };
  changes.push(replaceBody(targetRrset));
  await patchRrsets(settings, zone, changes);
  return recordFromValue(targetRrset, content);
}

export async function afuDeleteRecord(env: AfuDnsEnvironment, zone: AfuZone, recordId: string): Promise<void> {
  const settings = afuDnsSettings(env);
  if (!settings) throw new AfuDnsError("AfuCloud DNS is not configured", 503);
  const current = decodeId(recordId);
  if (!current) throw new AfuDnsError("Invalid DNS record identifier", 400);
  const snapshot = await readZone(settings, zone);
  const key = rrsetKey(current.name, current.type);
  const rrset = snapshot.rrsets.get(key);
  if (!rrset || !rrset.contents.includes(current.content)) {
    throw new AfuDnsError("DNS record not found in this zone", 404);
  }
  if (HIDDEN_TYPES.has(rrset.type)) throw new AfuDnsError(`${rrset.type} records are managed by AfuCloud DNS`, 400);
  const remaining = rrset.contents.filter(value => value !== current.content);
  await patchRrsets(settings, zone, [
    remaining.length
      ? replaceBody({ ...rrset, contents: remaining })
      : { name: absolute(rrset.name), type: rrset.type, changetype: "DELETE" },
  ]);
}

/** Deletes a whole zone, used when a customer removes a domain from AfuCloud. */
export async function afuDeleteZone(env: AfuDnsEnvironment, hostname: string): Promise<void> {
  const settings = afuDnsSettings(env);
  if (!settings) return;
  await request(settings, `/api/v1/servers/localhost/zones/${encodeURIComponent(absolute(hostname))}`, {
    method: "DELETE",
  });
}
