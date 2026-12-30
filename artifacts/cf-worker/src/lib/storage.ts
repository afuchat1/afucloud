import { AwsClient } from "aws4fetch";
import type { Env } from "../types";

const PUBLIC_IMAGE_BASE_URL = "https://cdn.afuchat.com/cloud/images";
/** Video, audio and other files are served from their own namespace so an
 * audio or document link never looks like — or lands on — an image URL. */
const PUBLIC_MEDIA_BASE_URL = "https://cdn.afuchat.com/cloud/media";

export function getStorageClient(env: Env): AwsClient {
  return new AwsClient({
    accessKeyId: env.CLOUDFLARE_R2_ACCESS_KEY_ID,
    secretAccessKey: env.CLOUDFLARE_R2_SECRET_ACCESS_KEY,
    service: "s3",
    region: "auto",
  });
}

function r2BaseUrl(env: Env): string {
  return `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET_NAME}`;
}

export function buildStorageKey(userId: string, projectId: string, imageId: string, ext: string): string {
  return `${userId}/${projectId}/${imageId}.${ext}`;
}

export async function generateUploadUrl(key: string, contentType: string, env: Env): Promise<string> {
  const aws = getStorageClient(env);
  const url = new URL(`${r2BaseUrl(env)}/${key}`);
  url.searchParams.set("X-Amz-Expires", "3600");
  const signed = await aws.sign(
    new Request(url.toString(), {
      method: "PUT",
      headers: { "Content-Type": contentType },
    }),
    { aws: { signQuery: true } },
  );
  return signed.url;
}

/**
 * New image URLs use AfuCloud's isolated CDN namespace. Keep object slashes as
 * path separators while escaping individual key segments. The legacy
 * img.afuchat.com R2 domain remains available for previously issued URLs.
 */
export function getPublicUrl(key: string, mediaKind?: string | null): string {
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  const base = mediaKind && mediaKind !== "image" ? PUBLIC_MEDIA_BASE_URL : PUBLIC_IMAGE_BASE_URL;
  return `${base}/${encodedKey}`;
}

export async function generateDownloadUrl(key: string, env: Env, expiresIn = 3600): Promise<string> {
  const aws = getStorageClient(env);
  const url = new URL(`${r2BaseUrl(env)}/${key}`);
  url.searchParams.set("X-Amz-Expires", String(expiresIn));
  const signed = await aws.sign(
    new Request(url.toString(), { method: "GET" }),
    { aws: { signQuery: true } },
  );
  return signed.url;
}

/** Writes bytes straight to the bucket. Used by the compression pass, which
 * replaces an upload with its smaller re-encoded copy before it is confirmed. */
export async function putObject(
  key: string,
  body: Uint8Array | ArrayBuffer,
  contentType: string,
  env: Env,
): Promise<void> {
  const aws = getStorageClient(env);
  const response = await aws.fetch(`${r2BaseUrl(env)}/${key}`, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body,
  });
  if (!response.ok) throw new Error(`R2 put failed: ${response.status}`);
}

export async function deleteObject(key: string, env: Env): Promise<void> {
  const aws = getStorageClient(env);
  await aws.fetch(`${r2BaseUrl(env)}/${key}`, { method: "DELETE" });
}

export async function copyObject(sourceKey: string, destinationKey: string, env: Env): Promise<void> {
  const aws = getStorageClient(env);
  const destination = `${r2BaseUrl(env)}/${destinationKey}`;
  const response = await aws.fetch(destination, {
    method: "PUT",
    headers: {
      "x-amz-copy-source": `/${env.R2_BUCKET_NAME}/${sourceKey}`,
    },
  });
  if (!response.ok) throw new Error(`R2 copy failed: ${response.status}`);
}
