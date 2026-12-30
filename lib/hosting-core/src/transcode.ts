import type { MediaKind } from "./media-kind";

/**
 * AfuCloud's transcoding policy. A still image is re-encoded inside the Worker;
 * a video or a recording is far too large and too CPU-heavy for an isolate, so
 * it is handed to the transcoder installed on AfuCloud's own server, which runs
 * ffmpeg and uploads a smaller file at the same resolution.
 *
 * This module only decides what to send and where it lands. The runner owns the
 * ffmpeg invocation, and the API owns the callback that records the result.
 */

export interface TranscodeTarget {
  /** Which ffmpeg pipeline the runner should use. */
  kind: "video" | "audio";
  /** Container extension of the transcoded object, e.g. "mp4". */
  format: string;
  /** Content type the transcoded object is stored and served as. */
  mimeType: string;
}

/**
 * The server that transcodes has one small core, so anything past this size is
 * left exactly as uploaded rather than starving every other job on the box.
 */
export const MAX_TRANSCODE_BYTES = 512 * 1024 * 1024;

const TARGETS: Record<"video" | "audio", TranscodeTarget> = {
  video: { kind: "video", format: "mp4", mimeType: "video/mp4" },
  audio: { kind: "audio", format: "m4a", mimeType: "audio/mp4" },
};

/**
 * The target for a file, or null when this file is not something the transcoder
 * handles. Images keep the Worker's own codec; an archive or a document is
 * already compressed and re-encoding it would only cost time.
 */
export function transcodeTarget(
  mimeType: string | null | undefined,
  mediaKind: MediaKind | string | null | undefined,
): TranscodeTarget | null {
  if (mediaKind === "video") return TARGETS.video;
  if (mediaKind === "audio") return TARGETS.audio;
  // A browser that reports nothing useful still tells us the family by MIME.
  const mime = String(mimeType ?? "").split(";")[0].trim().toLowerCase();
  if (mime.startsWith("video/")) return TARGETS.video;
  if (mime.startsWith("audio/")) return TARGETS.audio;
  return null;
}

/** True when this upload should be sent to the transcoder. */
export function shouldTranscode(
  mimeType: string | null | undefined,
  mediaKind: MediaKind | string | null | undefined,
  size: number | null | undefined,
): boolean {
  const bytes = Number(size ?? 0);
  if (!Number.isFinite(bytes) || bytes <= 0 || bytes > MAX_TRANSCODE_BYTES) return false;
  return transcodeTarget(mimeType, mediaKind) !== null;
}

/**
 * Where the transcoded copy is written. It never overwrites the upload: the
 * original stays in place until the smaller file has been written and measured,
 * so a failed or unhelpful transcode can never lose the user's file.
 */
export function transcodeObjectKey(key: string, format: string): string {
  const base = key.replace(/\.[a-z0-9]+$/i, "");
  return `${base}-compressed.${format}`;
}
