/**
 * What a stored file is, so one library can hold every kind of media.
 *
 * A project's media library is not an image library any more: the same upload
 * pipeline stores images, video, audio and any other file. The kind is recorded
 * with the object so the API and the dashboard can group and preview it without
 * re-guessing from the name every time.
 */
export type MediaKind = "image" | "video" | "audio" | "file";

const KIND_BY_EXTENSION: Record<string, MediaKind> = {
  // Images
  avif: "image",
  bmp: "image",
  gif: "image",
  heic: "image",
  heif: "image",
  ico: "image",
  jpeg: "image",
  jpg: "image",
  png: "image",
  svg: "image",
  tif: "image",
  tiff: "image",
  webp: "image",
  // Video
  "3gp": "video",
  avi: "video",
  m4v: "video",
  mkv: "video",
  mov: "video",
  mp4: "video",
  mpeg: "video",
  mpg: "video",
  ogv: "video",
  webm: "video",
  // Audio
  aac: "audio",
  aiff: "audio",
  alac: "audio",
  flac: "audio",
  m4a: "audio",
  mp3: "audio",
  oga: "audio",
  ogg: "audio",
  opus: "audio",
  wav: "audio",
  weba: "audio",
  // Documents and everything else stays a plain file
};

function extensionOf(filename?: string | null): string {
  if (typeof filename !== "string") return "";
  const base = filename.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * The kind of a file, from its content type and, when that says nothing useful
 * (a browser sends `application/octet-stream` for many formats), its extension.
 */
export function mediaKindFor(contentType?: string | null, filename?: string | null): MediaKind {
  const mime = typeof contentType === "string" ? contentType.split(";")[0].trim().toLowerCase() : "";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return KIND_BY_EXTENSION[extensionOf(filename)] ?? "file";
}
