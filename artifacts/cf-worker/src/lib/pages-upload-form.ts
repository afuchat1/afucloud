/**
 * Helpers for Cloudflare Pages Direct Upload.
 *
 * Pages keeps every file in an account-level asset store keyed by its content
 * hash. A deployment only references those hashes, so the files have to reach
 * the store through `POST /pages/assets/upload` first. A manifest that points at
 * a hash Cloudflare never received still deploys, but every request to that path
 * answers HTTP 500 with an empty body.
 */

export interface PagesFile {
  path: string;
  content: Uint8Array;
}

export interface PagesAsset {
  hash: string;
  contentType: string;
  content: Uint8Array;
}

/** Files Pages only honours when they arrive as file parts, not manifest entries. */
const CONFIG_FILES = new Set(["_headers", "_redirects", "_routes.json"]);

const CONTENT_TYPES: Record<string, string> = {
  css: "text/css",
  gif: "image/gif",
  htm: "text/html",
  html: "text/html",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript",
  json: "application/json",
  map: "application/json",
  mjs: "text/javascript",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml",
  txt: "text/plain",
  webmanifest: "application/manifest+json",
  webp: "image/webp",
  woff: "font/woff",
  woff2: "font/woff2",
  xml: "application/xml",
};

export function pagesPath(path: string): string {
  return `/${path.replace(/^\/+/, "")}`;
}

export function pagesContentType(path: string): string {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return CONTENT_TYPES[extension] ?? "application/octet-stream";
}

/**
 * Maps every published path to its content hash and lists the distinct assets
 * that have to exist in the Pages asset store before the deployment is created.
 */
export async function pagesAssetManifest(
  files: PagesFile[],
): Promise<{ manifest: Record<string, string>; assets: PagesAsset[] }> {
  const manifest: Record<string, string> = {};
  const byHash = new Map<string, PagesAsset>();
  for (const file of files) {
    const path = pagesPath(file.path);
    const hash = await contentHash(file.content);
    manifest[path] = hash;
    if (!byHash.has(hash)) {
      byHash.set(hash, { hash, contentType: pagesContentType(path), content: file.content });
    }
  }
  return { manifest, assets: [...byHash.values()] };
}

/**
 * The deployment request itself: the manifest as a plain text field, plus the
 * configuration files as file parts so Pages actually applies them.
 */
export function pagesDeploymentForm(
  branch: string,
  manifest: Record<string, string>,
  files: PagesFile[],
  commitMessage?: string,
): FormData {
  const form = new FormData();
  form.set("branch", branch);
  // A message is what later tells one deployment from another, e.g. the paused
  // page from the site it replaced.
  if (commitMessage) form.set("commit_message", commitMessage);
  // A manifest attached as a file part is rejected with HTTP 400 (8000096).
  form.set("manifest", JSON.stringify(manifest));
  for (const file of files) {
    const name = file.path.replace(/^\/+/, "");
    if (!CONFIG_FILES.has(name)) continue;
    form.append(name, new Blob([file.content as unknown as ArrayBuffer], { type: pagesContentType(name) }), name);
  }
  return form;
}

/** Body of `POST /pages/assets/upload`, one entry per asset. */
export function pagesAssetUploadBody(assets: PagesAsset[]): Array<Record<string, unknown>> {
  return assets.map(asset => ({
    key: asset.hash,
    value: base64(asset.content),
    metadata: { contentType: asset.contentType },
    base64: true,
  }));
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/**
 * Cloudflare Pages requires exactly 32 lowercase hexadecimal characters per
 * manifest hash, so the digest is truncated to 128 bits.
 */
async function contentHash(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
