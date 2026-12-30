import { initPhoton, PhotonImage, photonWasmModule } from "@cf-wasm/photon";

/**
 * AfuCloud's compression pass. Every image that lands in storage is decoded and
 * re-encoded here before it becomes part of the library, so a file uploaded
 * through the dashboard and one uploaded straight to the API end up the same
 * size. Pixel dimensions are never touched — only the bytes needed to describe
 * them — so a photo keeps its resolution while the stored object shrinks.
 *
 * The codec is Photon (Rust compiled to WebAssembly) and runs inside the
 * Worker: no external service, no per-image vendor, nothing leaves the edge.
 */

/** Formats the codec can decode. GIF and TIFF are excluded on purpose: decoding
 * them here would flatten an animation or a multi-page scan to one frame. */
const DECODABLE_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/bmp"]);

/** Quality for the lossy pass applied to JPEG photos. 72 is visually identical
 * at display size and typically halves the bytes of a camera or phone JPEG. */
const JPEG_QUALITY = 72;

/** A Worker has 128 MB of memory, so the largest file the pass will decode is
 * bounded by both bytes and pixels. Anything above these is stored untouched
 * instead of risking the isolate on one upload. */
const MAX_INPUT_BYTES = 12 * 1024 * 1024;
const MAX_INPUT_PIXELS = 30_000_000;

export interface CompressedImage {
  bytes: Uint8Array;
  width: number;
  height: number;
  /** File extension and content type of the re-encoded object. */
  format: "jpg" | "webp";
  mimeType: "image/jpeg" | "image/webp";
}

let photonReady: Promise<unknown> | null = null;

/**
 * Loads the WebAssembly codec once per isolate. Some runtimes initialize it on
 * import (Node does), so an already-started or finished init is reused instead
 * of calling into the codec twice.
 */
async function ensurePhoton(): Promise<void> {
  if (initPhoton.ready) return;
  if (initPhoton.promise) {
    await initPhoton.promise;
    return;
  }
  if (!photonReady) photonReady = initPhoton({ module_or_path: photonWasmModule });
  await photonReady;
}

function normalizedType(mimeType: string | null | undefined): string {
  return String(mimeType ?? "").toLowerCase().split(";")[0].trim();
}

/** True when the pass would attempt this content type at all. */
export function isCompressibleImage(mimeType: string | null | undefined): boolean {
  return DECODABLE_TYPES.has(normalizedType(mimeType));
}

/**
 * Re-encodes an image at its original dimensions and returns the smaller bytes,
 * or null when this pass does not apply. A JPEG photo is re-encoded lossily at
 * a lower quality; a PNG, WebP or BMP keeps every pixel by going to lossless
 * WebP, which also preserves transparency. If the result is not actually
 * smaller — a flat graphic saved as PNG, for instance — the upload is kept
 * exactly as it arrived.
 */
export async function compressImage(
  input: Uint8Array,
  mimeType: string | null | undefined,
): Promise<CompressedImage | null> {
  const type = normalizedType(mimeType);
  if (!DECODABLE_TYPES.has(type)) return null;
  if (input.byteLength === 0 || input.byteLength > MAX_INPUT_BYTES) return null;

  await ensurePhoton();

  let image: PhotonImage | null = null;
  try {
    image = PhotonImage.new_from_byteslice(input);
    const width = image.get_width();
    const height = image.get_height();
    if (!width || !height || width * height > MAX_INPUT_PIXELS) return null;

    const lossy = type === "image/jpeg" || type === "image/jpg";
    const bytes = lossy ? image.get_bytes_jpeg(JPEG_QUALITY) : image.get_bytes_webp();
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength >= input.byteLength) return null;
    return lossy
      ? { bytes, width, height, format: "jpg", mimeType: "image/jpeg" }
      : { bytes, width, height, format: "webp", mimeType: "image/webp" };
  } catch {
    // A file that claims to be an image but cannot be decoded is stored as-is.
    return null;
  } finally {
    image?.free();
  }
}
