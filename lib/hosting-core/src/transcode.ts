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
  kind: "video" | "audio" | "image";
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

const TARGETS: Record<"video" | "audio" | "image", TranscodeTarget> = {
  video: { kind: "video", format: "mp4", mimeType: "video/mp4" },
  audio: { kind: "audio", format: "m4a", mimeType: "audio/mp4" },
  image: { kind: "image", format: "webp", mimeType: "image/webp" },
};

/** The formats the Worker's own codec decodes, so only these are worth handing
 * to the server when the Worker cannot take them. */
const IMAGE_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/bmp"]);

/**
 * The largest image the Worker decodes itself. Above it the isolate would risk
 * its 128 MB of memory, so the file is stored as sent and the server compresses
 * it instead — the same limit `compress.ts` applies.
 */
export const MAX_WORKER_IMAGE_BYTES = 12 * 1024 * 1024;

/**
 * The target for a file, or null when this file is not something the transcoder
 * handles. An archive or a document is already compressed and re-encoding it
 * would only cost time.
 */
export function transcodeTarget(
  mimeType: string | null | undefined,
  mediaKind: MediaKind | string | null | undefined,
): TranscodeTarget | null {
  if (mediaKind === "video") return TARGETS.video;
  if (mediaKind === "audio") return TARGETS.audio;
  // A browser that reports nothing useful still tells us the family by MIME.
  const mime = String(mimeType ?? "").split(";")[0].trim().toLowerCase();
  if (mediaKind === "image") return IMAGE_TYPES.has(mime) ? TARGETS.image : null;
  if (mime.startsWith("video/")) return TARGETS.video;
  if (mime.startsWith("audio/")) return TARGETS.audio;
  if (IMAGE_TYPES.has(mime)) return TARGETS.image;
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
  const target = transcodeTarget(mimeType, mediaKind);
  if (!target) return false;
  // An image the Worker's codec can decode is already compressed there, so only
  // the ones too large for the isolate are sent to the server.
  if (target.kind === "image" && bytes <= MAX_WORKER_IMAGE_BYTES) return false;
  return true;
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

/**
 * Transcoding runs ffmpeg on AfuCloud's own server, so it is the one part of the
 * compression pipeline a plan pays for: the Free plan keeps the Worker's own
 * image compression, and every paid AfuCloud or AfuChat plan includes server-side
 * video, audio and large-image compression. An unknown or missing key is Free.
 */
const TRANSCODE_PLAN_KEYS = new Set(["standard", "pro", "platinum", "starter", "business", "agency"]);

export function planIncludesTranscode(planKey: unknown): boolean {
  return typeof planKey === "string" && TRANSCODE_PLAN_KEYS.has(planKey.trim().toLowerCase());
}
