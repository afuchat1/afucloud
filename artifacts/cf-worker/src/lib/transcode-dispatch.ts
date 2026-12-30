import type { Env } from "../types";
import { shouldTranscode, transcodeObjectKey, transcodeTarget } from "@workspace/hosting-core/transcode";
import { buildRunnerToken, buildRunnerUrl } from "./build-dispatch";
import { generateDownloadUrl, generateUploadUrl } from "./storage";

/**
 * Sends an uploaded video or recording to the transcoder installed on AfuCloud's
 * own server. The Worker cannot run ffmpeg, so the runner re-encodes the file at
 * the resolution it arrived with and writes the smaller copy to its own storage
 * key; the callback then switches the library entry over to it.
 */

export function transcodeCallbackUrl(env: Env): string | null {
  const base = typeof env.API_BASE_URL === "string" ? env.API_BASE_URL.trim() : "";
  if (!base) return null;
  return `${base.replace(/\/+$/, "")}/v1/internal/transcode-callback`;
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
 * Hands the upload to the runner. Returns false when this file is not something
 * the transcoder handles or no runner is configured, so a missing transcoder
 * never blocks an upload.
 */
export async function dispatchTranscode(env: Env, input: TranscodeInput): Promise<boolean> {
  if (!shouldTranscode(input.mimeType, input.mediaKind, input.size)) return false;
  const target = transcodeTarget(input.mimeType, input.mediaKind);
  if (!target) return false;
  const runnerUrl = buildRunnerUrl(env);
  const runnerToken = buildRunnerToken(env);
  const callbackUrl = transcodeCallbackUrl(env);
  if (!runnerUrl || !runnerToken || !callbackUrl) return false;

  const storageKey = transcodeObjectKey(input.storageKey, target.format);
  // The runner reads the upload and writes the result with short-lived signed
  // URLs, so it never holds storage credentials of its own.
  const [sourceUrl, uploadUrl] = await Promise.all([
    generateDownloadUrl(input.storageKey, env, 3600),
    generateUploadUrl(storageKey, target.mimeType, env),
  ]);

  const response = await fetch(`${runnerUrl}/transcode`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${runnerToken}`,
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
      callbackToken: runnerToken,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`The transcoder rejected the job (${response.status})`);
  }
  return true;
}
