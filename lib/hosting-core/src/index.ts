const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer as ArrayBuffer;
}

export function randomUrlSafeToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function hashText(value: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}

export function constantTimeEqual(left: string, right: string): boolean {
  let difference = left.length ^ right.length;
  const size = Math.max(left.length, right.length);
  for (let index = 0; index < size; index += 1) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

/** The AfuCloud domain every hosted site is published under. */
export const AFUCLOUD_SITE_DOMAIN = "afuchat.com";

/**
 * Public label of a hosted site: its provider project name without the internal
 * `afu-` prefix, so a site reads as `preview-<project>.afuchat.com`.
 */
export function siteLabel(providerProjectName: string): string {
  const name = providerProjectName.trim().toLowerCase();
  return name.replace(/^afu-/, "") || name;
}

/** Platform-owned hostname of a hosted site, e.g. `preview-amkaweesi.afuchat.com`. */
export function platformSiteHostname(
  providerProjectName: string,
  domain: string = AFUCLOUD_SITE_DOMAIN,
): string {
  return `preview-${siteLabel(providerProjectName)}.${domain}`;
}

/**
 * The readable label a site is published on, e.g. `preview-honeybee`. The
 * provider project name is internal — it carries the organization and a random
 * suffix — so the address a person shares never uses it.
 */
export function siteAddressName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    // Kept well under the 63-character label limit so a collision suffix and
    // the domain still fit, while a descriptive name is never cut mid-word.
    .slice(0, 40);
  return `preview-${base || "site"}`;
}

/** Public hostname for a site name, e.g. `preview-honeybee.afuchat.com`. */
export function siteAddressHostname(name: string, domain: string = AFUCLOUD_SITE_DOMAIN): string {
  return `${siteAddressName(name)}.${domain}`;
}

/** Public URL a hosted site is served from. */
export function platformSiteUrl(
  providerProjectName: string,
  domain: string = AFUCLOUD_SITE_DOMAIN,
): string {
  return `https://${platformSiteHostname(providerProjectName, domain)}`;
}

function encryptionKey(encodedKey: string): Promise<CryptoKey> {
  const keyBytes = base64UrlToBytes(encodedKey);
  if (keyBytes.length !== 32) {
    throw new Error("HOSTING_ENCRYPTION_KEY must be a 32-byte base64url value");
  }
  return crypto.subtle.importKey(
    "raw",
    toArrayBuffer(keyBytes),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptHostingSecret(value: string, encodedKey: string): Promise<string> {
  const key = await encryptionKey(encodedKey);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(value),
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(ciphertext))}`;
}

export async function decryptHostingSecret(encrypted: string, encodedKey: string): Promise<string> {
  const [version, ivValue, ciphertextValue, ...extra] = encrypted.split(".");
  if (version !== "v1" || !ivValue || !ciphertextValue || extra.length) {
    throw new Error("Stored hosting secret has an unsupported format");
  }
  const key = await encryptionKey(encodedKey);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(base64UrlToBytes(ivValue)) },
    key,
    toArrayBuffer(base64UrlToBytes(ciphertextValue)),
  );
  return decoder.decode(plaintext);
}

export async function verifyGitHubWebhookSignature(
  body: string,
  signatureHeader: string | null,
  webhookSecret: string,
): Promise<boolean> {
  if (!signatureHeader || !/^sha256=[a-f0-9]{64}$/i.test(signatureHeader)) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(body)),
  );
  return constantTimeEqual(`sha256=${hex(signature)}`, signatureHeader.toLowerCase());
}

function pemBytes(privateKey: string): ArrayBuffer {
  const contents = privateKey
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");
  return toArrayBuffer(base64UrlToBytes(contents.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")));
}

function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let value = length; value > 0; value = Math.floor(value / 256)) bytes.unshift(value % 256);
  return [0x80 | bytes.length, ...bytes];
}

function derElement(tag: number, content: Uint8Array): Uint8Array {
  const header = [tag, ...derLength(content.length)];
  const result = new Uint8Array(header.length + content.length);
  result.set(header);
  result.set(content, header.length);
  return result;
}

function isPkcs8Key(der: Uint8Array): boolean {
  // PrivateKeyInfo: SEQUENCE { INTEGER 0, SEQUENCE { OID, ... } }.
  // RSAPrivateKey (PKCS#1) starts its second element with an INTEGER instead.
  return der[0] === 0x30 && der[4] === 0x02 && der[5] === 0x01 && der[6] === 0x00 && der[7] === 0x30 && der[8] === 0x0d;
}

function pkcs8FromPkcs1(der: Uint8Array): Uint8Array {
  const rsaEncryption = new Uint8Array([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);
  return derElement(0x30, new Uint8Array([
    ...derElement(0x02, new Uint8Array([0x00])),
    ...derElement(0x30, rsaEncryption),
    ...derElement(0x04, der),
  ]));
}

// GitHub Apps hand out PKCS#1 keys ("RSA PRIVATE KEY"), but WebCrypto only
// imports PKCS#8, so normalise whichever form the secret holds.
function rsaPrivateKeyBytes(privateKey: string): ArrayBuffer {
  // Drop the PEM armour first: its words are alphanumeric and would otherwise
  // survive the base64 filter below and corrupt the key.
  const armor = /-{3,}(?:BEGIN|END)[^-]*-{3,}/g;
  const base64 = privateKey.replace(armor, "").replace(/[^A-Za-z0-9+/=]/g, "");
  const der = new Uint8Array(pemBytes(base64));
  return toArrayBuffer(isPkcs8Key(der) ? der : pkcs8FromPkcs1(der));
}

export async function createGitHubAppJwt(appId: string, privateKey: string): Promise<string> {
  if (!appId || !privateKey) throw new Error("GitHub App credentials are not configured");
  const now = Math.floor(Date.now() / 1000);
  const header = bytesToBase64Url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = bytesToBase64Url(encoder.encode(JSON.stringify({
    iat: now - 30,
    exp: now + 8 * 60,
    iss: appId,
  })));
  const unsigned = `${header}.${payload}`;
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "pkcs8",
      rsaPrivateKeyBytes(privateKey),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch {
    throw new Error("GitHub App private key could not be read. Update GITHUB_APP_PRIVATE_KEY on the API worker.");
  }
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(unsigned));
  return `${unsigned}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

export interface GitHubInstallationToken {
  token: string;
  expires_at: string;
}

export interface GitHubRepository {
  id: number;
  full_name: string;
  name: string;
  private: boolean;
  default_branch: string;
  /** ISO timestamp of the last push, used to rank repositories by newest commit. */
  pushed_at?: string | null;
  owner: { login: string; id?: number };
}

export interface GitHubInstallation {
  id: number;
  account: { login: string; type: string };
}

async function githubJson<T>(url: string, token: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(12_000),
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "AfuCloud-Hosting",
      ...Object.fromEntries(new Headers(init.headers).entries()),
    },
  });
  if (!response.ok) {
    // GitHub explains the rejection in the body ("Validation failed", the
    // offending field, a docs link). Keep it: the bare status alone leaves an
    // operator guessing which permission or input GitHub objected to.
    let detail = "";
    try {
      const body = await response.json() as { message?: unknown; documentation_url?: unknown };
      if (typeof body.message === "string" && body.message) {
        detail = `: ${body.message}`;
        if (typeof body.documentation_url === "string" && body.documentation_url) {
          detail += ` (${body.documentation_url})`;
        }
      }
    } catch {
      // A non-JSON error body (rate-limit page, proxy error) leaves the status alone.
    }
    throw new Error(`GitHub request failed with HTTP ${response.status}${detail}`);
  }
  return response.json() as Promise<T>;
}

export async function getGitHubUser(token: string): Promise<{ id: number; login: string }> {
  const user = await githubJson<{ id?: number; login?: string }>("https://api.github.com/user", token);
  if (!Number.isSafeInteger(user.id) || typeof user.login !== "string") {
    throw new Error("GitHub user authorization returned an incomplete identity");
  }
  return { id: user.id as number, login: user.login };
}

export async function listGitHubUserInstallations(token: string): Promise<GitHubInstallation[]> {
  const installations: GitHubInstallation[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const result = await githubJson<{
      installations?: Array<{ id?: number; account?: { login?: string; type?: string } }>;
    }>(
      `https://api.github.com/user/installations?per_page=100&page=${page}`,
      token,
    );
    const pageItems = Array.isArray(result.installations) ? result.installations : [];
    for (const item of pageItems) {
      if (Number.isSafeInteger(item.id) && item.account?.login && item.account?.type) {
        installations.push({
          id: item.id as number,
          account: { login: item.account.login, type: item.account.type },
        });
      }
    }
    if (pageItems.length < 100) break;
  }
  return installations;
}

export async function userCanAccessGitHubInstallation(
  token: string,
  installationId: string,
): Promise<boolean> {
  const installations = await listGitHubUserInstallations(token);
  return installations.some(item => String(item.id) === installationId);
}

export async function createGitHubInstallationToken(
  appId: string,
  privateKey: string,
  installationId: string,
): Promise<GitHubInstallationToken> {
  const appJwt = await createGitHubAppJwt(appId, privateKey);
  // No explicit permission set: GitHub rejects the whole request with 422 when
  // one requested permission was not granted to the app (or is awaiting
  // approval), which blocked repository listing entirely. Without the body the
  // token carries exactly the permissions the app itself holds.
  return githubJson<GitHubInstallationToken>(
    `https://api.github.com/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
    appJwt,
    { method: "POST" },
  );
}

export async function getGitHubInstallationDetails(
  appId: string,
  privateKey: string,
  installationId: string,
): Promise<GitHubInstallation> {
  const appJwt = await createGitHubAppJwt(appId, privateKey);
  return githubJson<GitHubInstallation>(
    `https://api.github.com/app/installations/${encodeURIComponent(installationId)}`,
    appJwt,
  );
}

export async function listGitHubInstallationRepositories(token: string): Promise<GitHubRepository[]> {
  const repositories: GitHubRepository[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const response = await githubJson<{ repositories?: GitHubRepository[] }>(
      `https://api.github.com/installation/repositories?per_page=100&page=${page}`,
      token,
    );
    const batch = Array.isArray(response.repositories) ? response.repositories : [];
    repositories.push(...batch);
    if (batch.length < 100) return repositories;
  }
  return repositories;
}

export async function listGitHubRepositoryBranches(
  token: string,
  repositoryFullName: string,
): Promise<string[]> {
  const [owner, name] = repositoryFullName.split("/");
  if (!owner || !name || repositoryFullName.split("/").length !== 2) {
    throw new Error("Invalid GitHub repository name");
  }
  const names: string[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const branches = await githubJson<Array<{ name?: string }>>(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/branches?per_page=100&page=${page}`,
      token,
    );
    names.push(...branches.flatMap(branch => typeof branch.name === "string" ? [branch.name] : []));
    if (branches.length < 100) return names;
  }
  return names;
}

export async function getGitHubRepositoryBranch(
  token: string,
  repositoryFullName: string,
  branchName: string,
): Promise<{ name: string; commitSha: string }> {
  const [owner, name] = repositoryFullName.split("/");
  if (!owner || !name || repositoryFullName.split("/").length !== 2 || !branchName || branchName.length > 255) {
    throw new Error("Invalid GitHub branch");
  }
  const branch = await githubJson<{
    name?: string;
    commit?: { sha?: string };
  }>(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/branches/${encodeURIComponent(branchName)}`,
    token,
  );
  if (typeof branch.name !== "string" || typeof branch.commit?.sha !== "string") {
    throw new Error("GitHub branch details were incomplete");
  }
  return { name: branch.name, commitSha: branch.commit.sha };
}

/**
 * Lists one directory of a repository. Returns an empty list for a path the
 * repository does not have, so callers can probe optional workspace folders.
 */
export async function listGitHubRepositoryDirectory(
  token: string,
  repositoryFullName: string,
  directoryPath: string,
): Promise<Array<{ name: string; path: string; type: "file" | "dir" }>> {
  const [owner, name] = repositoryFullName.split("/");
  if (!owner || !name || repositoryFullName.split("/").length !== 2) {
    throw new Error("Invalid GitHub repository name");
  }
  const safePath = directoryPath === "" || directoryPath === "." ? "" : directoryPath;
  if (safePath && !isSafeRelativePath(safePath)) throw new Error("Invalid GitHub repository directory path");
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${safePath.split("/").filter(Boolean).map(encodeURIComponent).join("/")}`;
  const response = await fetch(url, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "AfuCloud-Hosting",
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`GitHub directory lookup failed with HTTP ${response.status}`);
  const result = await response.json() as unknown;
  if (!Array.isArray(result)) return [];
  return result.flatMap(entry => {
    const item = entry as { name?: unknown; path?: unknown; type?: unknown };
    if (typeof item.name !== "string" || typeof item.path !== "string") return [];
    if (item.type !== "file" && item.type !== "dir") return [];
    return [{ name: item.name, path: item.path, type: item.type as "file" | "dir" }];
  });
}

export async function readGitHubRepositoryFile(
  token: string,
  repositoryFullName: string,
  filePath: string,
): Promise<string | null> {
  const [owner, name] = repositoryFullName.split("/");
  if (!owner || !name || repositoryFullName.split("/").length !== 2 || !isSafeRelativePath(filePath)) {
    throw new Error("Invalid GitHub repository file path");
  }
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${filePath.split("/").map(encodeURIComponent).join("/")}`;
  const response = await fetch(url, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "AfuCloud-Hosting",
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub file lookup failed with HTTP ${response.status}`);
  const result = await response.json() as { type?: unknown; size?: unknown; encoding?: unknown; content?: unknown };
  if (result.type !== "file" || result.encoding !== "base64" || typeof result.content !== "string") {
    return null;
  }
  if (typeof result.size === "number" && result.size > 128_000) return null;
  try {
    return decoder.decode(base64UrlToBytes(result.content.replace(/\+/g, "-").replace(/\//g, "_").replace(/\s/g, "").replace(/=+$/g, "")));
  } catch {
    return null;
  }
}

export interface GitHubRepositoryFile {
  path: string;
  content: Uint8Array;
}

const REPOSITORY_FILE_LIMIT = 300;
const REPOSITORY_BYTES_LIMIT = 20 * 1024 * 1024;
const REPOSITORY_FILE_BYTES_LIMIT = 4 * 1024 * 1024;

/**
 * Reads every file of a branch so a site that needs no build can be published
 * by direct upload. Cloudflare's own Git app only sees repositories it was
 * installed on, so a customer's repository is read with the AfuCloud GitHub App.
 */
export async function listGitHubRepositoryFiles(
  token: string,
  repositoryFullName: string,
  ref: string,
): Promise<GitHubRepositoryFile[]> {
  const [owner, name] = repositoryFullName.split("/");
  if (!owner || !name || repositoryFullName.split("/").length !== 2 || !ref || ref.length > 255) {
    throw new Error("Invalid GitHub repository reference");
  }
  const treeUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/git/trees/${encodeURIComponent(ref)}?recursive=1`;
  const tree = await githubJson<{
    tree?: Array<{ path?: unknown; type?: unknown; sha?: unknown; size?: unknown }>;
    truncated?: unknown;
  }>(treeUrl, token);
  const blobs = (tree.tree ?? []).filter(entry =>
    entry.type === "blob" &&
    typeof entry.path === "string" &&
    typeof entry.sha === "string" &&
    !entry.path.startsWith(".git/") &&
    !entry.path.includes("node_modules/") &&
    (typeof entry.size !== "number" || entry.size <= REPOSITORY_FILE_BYTES_LIMIT),
  ) as Array<{ path: string; sha: string }>;
  if (tree.truncated === true || blobs.length > REPOSITORY_FILE_LIMIT) {
    throw new Error("This repository has too many files to publish as a static site.");
  }
  if (!blobs.length) throw new Error("This repository has no files to publish.");

  const files: GitHubRepositoryFile[] = [];
  let totalBytes = 0;
  for (const blob of blobs) {
    const payload = await githubJson<{ content?: unknown; encoding?: unknown }>(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/git/blobs/${encodeURIComponent(blob.sha)}`,
      token,
    );
    if (payload.encoding !== "base64" || typeof payload.content !== "string") {
      throw new Error("GitHub returned an unreadable file while preparing this site.");
    }
    const content = base64UrlToBytes(
      payload.content.replace(/\+/g, "-").replace(/\//g, "_").replace(/\s/g, "").replace(/=+$/g, ""),
    );
    totalBytes += content.byteLength;
    if (totalBytes > REPOSITORY_BYTES_LIMIT) {
      throw new Error("This repository is too large to publish as a static site.");
    }
    files.push({ path: blob.path, content });
  }
  return files;
}

export function isSafeRelativePath(value: string): boolean {
  return value === "." ||
    (value.length > 0 &&
      value.length <= 240 &&
      !value.startsWith("/") &&
      !value.includes("\\") &&
      value.split("/").every(part => part !== "" && part !== "." && part !== ".."));
}

export * from "./project-plan";
export * from "./hosting-plans";
export * from "./media-kind";

export function redactSecretValues(message: string, secrets: string[]): string {
  let redacted = message;
  for (const secret of secrets) {
    if (secret.length >= 4) redacted = redacted.split(secret).join("[REDACTED]");
  }
  return redacted.slice(0, 8000);
}
