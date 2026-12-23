/**
 * Builds the multipart body Cloudflare Pages expects for a direct upload: a
 * manifest of every published path with its SHA-256, plus one form field per
 * file named by that hash.
 */
export async function pagesUploadForm(
  branch: string,
  files: Array<{ path: string; content: Uint8Array }>,
): Promise<FormData> {
  const manifest: Record<string, string> = {};
  const form = new FormData();
  form.set("branch", branch);
  for (const file of files) {
    const path = `/${file.path.replace(/^\/+/, "")}`;
    const hash = await contentHash(file.content);
    manifest[path] = hash;
    form.append(hash, new Blob([file.content as unknown as ArrayBuffer]), path);
  }
  form.set("manifest", JSON.stringify(manifest));
  return form;
}

/**
 * Cloudflare Pages requires exactly 32 lowercase hexadecimal characters per
 * manifest hash, so the digest is truncated to 128 bits.
 */
async function contentHash(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
