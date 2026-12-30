import { shouldTranscode, transcodeObjectKey, transcodeTarget } from "@workspace/hosting-core/transcode";
import { generateSignedGetUrl, generateUploadUrl, hasCredentials } from "./storage";

/**
 * Hands an uploaded video or recording to the transcoder installed on AfuCloud's
 * server, the same way the production Worker does. Node cannot re-encode media
 * on a request thread, and the file is too large to buffer, so the runner reads
 * it with a signed URL and writes the smaller copy with a signed upload URL.
 */

export function transcodeCallbackUrl(): string | null {
  const base = (process.env.API_BASE_URL ?? "").trim();
  if (!base) return null;
  return `${base.replace(/\/+$/, "")}/v1/internal/transcode-callback`;
}

export function transcodeRunner(): { url: string; token: string } | null {
  const url = (process.env.BUILD_RUNNER_URL ?? process.env.VPS_RUNNER_URL ?? "").trim();
  const token = (process.env.BUILD_RUNNER_TOKEN ?? process.env.VPS_RUNNER_TOKEN ?? "").trim();
  return url && token ? { url, token } : null;
}

export interface TranscodeInput {
  imageId: string;
  projectId: string;
  organizationId: string;
  storageKey: string;
  mimeType: string | null;
  mediaKind: string | null;
  size: number | null;
}

/**
 * Returns false when the file is not something the transcoder handles, or when
 * this deployment has no runner or no object storage to sign for. Transcoding
 * never blocks an upload.
 */
export async function dispatchTranscode(input: TranscodeInput): Promise<boolean> {
  if (!shouldTranscode(input.mimeType, input.mediaKind, input.size)) return false;
  const target = transcodeTarget(input.mimeType, input.mediaKind);
  const runner = transcodeRunner();
  const callbackUrl = transcodeCallbackUrl();
  if (!target || !runner || !callbackUrl || !hasCredentials()) return false;

  const storageKey = transcodeObjectKey(input.storageKey, target.format);
  const [sourceUrl, uploadUrl] = await Promise.all([
    generateSignedGetUrl(input.storageKey, 3600),
    generateUploadUrl(storageKey, target.mimeType, 3600),
  ]);

  const response = await fetch(`${runner.url}/transcode`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${runner.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      transcodeId: input.imageId,
      projectId: input.projectId,
      organizationId: input.organizationId,
      sourceUrl,
      uploadUrl,
      storageKey,
      contentType: target.mimeType,
      mediaKind: target.kind,
      callbackUrl,
      callbackToken: runner.token,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`The transcoder rejected the job (${response.status})`);
  return true;
}
