/**
 * Local image inspection used before an upload starts.
 *
 * Everything here runs in the browser: the file is decoded once to prove it is a
 * real, displayable image, and its EXIF capture metadata (date taken + camera) is
 * read from the bytes. No AI service and no network call are involved, so
 * screening uploads never spends AI credits.
 */

export type ImageInspection = {
  ok: boolean;
  width: number | null;
  height: number | null;
  takenAt: string | null;
  origin: string | null;
  error?: string;
};

type ExifFields = { takenAt?: string; make?: string; model?: string };

const EXIF_SCAN_BYTES = 256 * 1024;

/** Formats browsers cannot decode locally; they are accepted without a decode check. */
const UNDECODABLE_TYPES = new Set(['image/heic', 'image/heif']);

function findExifStart(bytes: Uint8Array): number | null {
  // JPEG APP1 segment: "Exif\0\0" followed by the TIFF block.
  for (let i = 0; i + 6 < bytes.length; i += 1) {
    if (
      bytes[i] === 0x45 && bytes[i + 1] === 0x78 && bytes[i + 2] === 0x69 &&
      bytes[i + 3] === 0x66 && bytes[i + 4] === 0x00 && bytes[i + 5] === 0x00
    ) {
      return i + 6;
    }
  }
  // PNG: an "eXIf" chunk whose payload is the TIFF block itself.
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (isPng) {
    let offset = 8;
    while (offset + 8 <= bytes.length) {
      const length =
        (bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
      const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
      if (type === 'eXIf') return offset + 8;
      if (type === 'IEND') break;
      offset += 12 + length;
    }
  }
  return null;
}

function parseExifDate(value: string, offset?: string): string | undefined {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value.trim());
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second] = match;
  const zone = offset && /^[+-]\d{2}:\d{2}$/.test(offset.trim()) ? offset.trim() : '';
  const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}${zone}`);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function parseExif(buffer: ArrayBuffer): ExifFields {
  const bytes = new Uint8Array(buffer);
  const start = findExifStart(bytes);
  if (start == null || start + 8 > bytes.length) return {};
  const view = new DataView(buffer);
  const order = String.fromCharCode(bytes[start], bytes[start + 1]);
  const little = order === 'II';
  if (!little && order !== 'MM') return {};

  const u16 = (offset: number) => (offset + 2 <= buffer.byteLength ? view.getUint16(offset, little) : 0);
  const u32 = (offset: number) => (offset + 4 <= buffer.byteLength ? view.getUint32(offset, little) : 0);
  const ascii = (offset: number, length: number) => {
    let text = '';
    for (let i = 0; i < length && offset + i < bytes.length; i += 1) {
      const code = bytes[offset + i];
      if (code === 0) break;
      text += String.fromCharCode(code);
    }
    return text.trim();
  };

  const readIfd = (ifdOffset: number): Array<{ tag: number; value: string | number }> => {
    const entries: Array<{ tag: number; value: string | number }> = [];
    if (ifdOffset + 2 > buffer.byteLength) return entries;
    const count = u16(ifdOffset);
    for (let i = 0; i < count; i += 1) {
      const entry = ifdOffset + 2 + i * 12;
      if (entry + 12 > buffer.byteLength) break;
      const tag = u16(entry);
      const type = u16(entry + 2);
      const length = u32(entry + 4);
      if (type === 2) {
        const inline = length <= 4;
        const valueOffset = inline ? entry + 8 : start + u32(entry + 8);
        entries.push({ tag, value: ascii(valueOffset, Math.min(length, 256)) });
      } else if (type === 4 && length === 1) {
        entries.push({ tag, value: u32(entry + 8) });
      }
    }
    return entries;
  };

  const ifd0 = readIfd(start + u32(start + 4));
  const exifPointer = ifd0.find(entry => entry.tag === 0x8769);
  const exifIfd = typeof exifPointer?.value === 'number' ? readIfd(start + exifPointer.value) : [];

  const tagValue = (entries: Array<{ tag: number; value: string | number }>, tag: number) => {
    const found = entries.find(entry => entry.tag === tag);
    return typeof found?.value === 'string' ? found.value : undefined;
  };

  const dateRaw = tagValue(exifIfd, 0x9003) ?? tagValue(exifIfd, 0x9004);
  const offsetRaw = tagValue(exifIfd, 0x9011);
  return {
    takenAt: dateRaw ? parseExifDate(dateRaw, offsetRaw) : undefined,
    make: tagValue(ifd0, 0x010f),
    model: tagValue(ifd0, 0x0110),
  };
}

async function decodeDimensions(file: File): Promise<{ width: number; height: number } | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      const dimensions = { width: bitmap.width, height: bitmap.height };
      bitmap.close?.();
      return dimensions;
    } catch {
      // Fall back to an <img> decode below; some browsers refuse SVG in createImageBitmap.
    }
  }
  return new Promise(resolve => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const dimensions = { width: image.naturalWidth, height: image.naturalHeight };
      URL.revokeObjectURL(objectUrl);
      resolve(dimensions.width && dimensions.height ? dimensions : null);
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(null);
    };
    image.src = objectUrl;
  });
}

/** Reads the capture date and camera reported inside the file's EXIF block, if any. */
export async function readExifMetadata(file: Blob): Promise<{ takenAt?: string; origin?: string }> {
  let exif: ExifFields = {};
  try {
    exif = parseExif(await file.slice(0, EXIF_SCAN_BYTES).arrayBuffer());
  } catch {
    exif = {};
  }
  const device = [exif.make, exif.model].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  return { takenAt: exif.takenAt, origin: device || undefined };
}

/** Screens one file: drops broken images and reports capture metadata for the rest. */
export async function inspectImageFile(file: File): Promise<ImageInspection> {
  if (!file.size) {
    return { ok: false, width: null, height: null, takenAt: null, origin: null, error: 'Empty file — skipped' };
  }

  const exif = await readExifMetadata(file);

  const dimensions = await decodeDimensions(file);
  if (!dimensions && !UNDECODABLE_TYPES.has(file.type.toLowerCase())) {
    return { ok: false, width: null, height: null, takenAt: null, origin: null, error: 'Broken image — skipped' };
  }

  const takenAt = exif.takenAt ?? (file.lastModified ? new Date(file.lastModified).toISOString() : null);
  return {
    ok: true,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
    takenAt,
    origin: exif.origin ?? 'Web upload',
  };
}

export type ImageGroup<T> = { key: string; label: string; images: T[] };

/** Groups images into month sections using the date taken, then the upload date. */
export function groupImagesByMonth<T extends { takenAt?: string | null; createdAt: string }>(
  images: T[],
): ImageGroup<T>[] {
  const buckets = new Map<string, { label: string; sortKey: number; images: T[] }>();

  for (const image of images) {
    const date = new Date(image.takenAt || image.createdAt);
    const valid = Number.isFinite(date.getTime());
    const key = valid ? `${date.getFullYear()}-${date.getMonth()}` : 'unknown';
    const bucket = buckets.get(key) ?? {
      label: valid
        ? date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
        : 'Date not recorded',
      sortKey: valid ? date.getFullYear() * 12 + date.getMonth() : -1,
      images: [],
    };
    bucket.images.push(image);
    buckets.set(key, bucket);
  }

  return Array.from(buckets.entries())
    .sort((a, b) => b[1].sortKey - a[1].sortKey)
    .map(([key, bucket]) => ({ key, label: bucket.label, images: bucket.images }));
}
