/**
 * Artwork pulled out of a media file itself, so the dashboard can show what a
 * file is before anyone plays it.
 *
 * Audio carries its cover art inside the file — an ID3 `APIC` frame in an MP3,
 * a `covr` atom in an MP4/M4A — so we read the first slice of the file (and the
 * last slice when the metadata sits at the end) and turn the picture into a blob
 * URL. A video has no poster of its own, so one frame is captured into a canvas.
 * Both return `null` when the file holds nothing usable, and the tile keeps its
 * plain placeholder.
 */

const SCAN_BYTES = 512 * 1024;

type Picture = { mime: string; data: Uint8Array };

type Slice = { bytes: Uint8Array; total: number | null };

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length && offset + i < bytes.length; i += 1) out += String.fromCharCode(bytes[offset + i]);
  return out;
}

function uint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
  );
}

/** ID3v2 stores frame sizes as four 7-bit groups so no byte looks like a synch word. */
function syncSafe(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] & 0x7f) << 21) |
    ((bytes[offset + 1] & 0x7f) << 14) |
    ((bytes[offset + 2] & 0x7f) << 7) |
    (bytes[offset + 3] & 0x7f)
  );
}

async function readSlice(source: string, start: number, end: number): Promise<Slice> {
  const response = await fetch(source, { headers: { Range: `bytes=${start}-${end}` } });
  if (!response.ok && response.status !== 206) throw new Error(`Could not read the file (${response.status}).`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const range = response.headers.get('content-range');
  const total = range ? Number(range.split('/')[1]) || null : null;
  return { bytes, total };
}

/** An `APIC` frame: encoding, MIME type, picture type, description, then the picture. */
function pictureFromApic(frame: Uint8Array): Picture | null {
  if (frame.length < 4) return null;
  const encoding = frame[0];
  let cursor = 1;
  while (cursor < frame.length && frame[cursor] !== 0) cursor += 1;
  const mime = ascii(frame, 1, cursor - 1).toLowerCase();
  cursor += 1; // the MIME type's terminator
  cursor += 1; // picture type
  if (encoding === 1 || encoding === 2) {
    while (cursor + 1 < frame.length && !(frame[cursor] === 0 && frame[cursor + 1] === 0)) cursor += 2;
    cursor += 2;
  } else {
    while (cursor < frame.length && frame[cursor] !== 0) cursor += 1;
    cursor += 1;
  }
  if (cursor >= frame.length) return null;
  return { mime: mime || 'image/jpeg', data: frame.subarray(cursor) };
}

function pictureFromId3(bytes: Uint8Array): Picture | null {
  if (ascii(bytes, 0, 3) !== 'ID3' || bytes.length < 10) return null;
  const version = bytes[3];
  const end = Math.min(bytes.length, 10 + syncSafe(bytes, 6));
  let cursor = 10;
  if (bytes[5] & 0x40) cursor += version === 4 ? syncSafe(bytes, cursor) : uint32(bytes, cursor) + 4;
  while (cursor + 10 <= end) {
    const id = ascii(bytes, cursor, 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) return null;
    const size = version === 4 ? syncSafe(bytes, cursor + 4) : uint32(bytes, cursor + 4);
    const body = cursor + 10;
    if (size <= 0 || body + size > bytes.length) return null;
    if (id === 'APIC') return pictureFromApic(bytes.subarray(body, body + size));
    cursor = body + size;
  }
  return null;
}

const MP4_CONTAINER_ATOMS = new Set(['moov', 'udta', 'meta', 'ilst', 'trak', 'mdia', 'minf', 'stbl']);

/** A `covr` atom holds one `data` atom: size, 'data', type word, locale, picture. */
function pictureFromCovr(bytes: Uint8Array, start: number, end: number): Picture | null {
  if (start + 16 > end || ascii(bytes, start + 4, 4) !== 'data') return null;
  const type = uint32(bytes, start + 8) & 0xffffff;
  return { mime: type === 14 ? 'image/png' : 'image/jpeg', data: bytes.subarray(start + 16, end) };
}

function pictureFromMp4(bytes: Uint8Array, start: number, end: number): Picture | null {
  let cursor = start;
  while (cursor + 8 <= end) {
    const size = uint32(bytes, cursor);
    const type = ascii(bytes, cursor + 4, 4);
    if (size < 8 || cursor + size > end) return null;
    if (type === 'covr') return pictureFromCovr(bytes, cursor + 8, cursor + size);
    if (MP4_CONTAINER_ATOMS.has(type)) {
      // `meta` carries a version/flags word before its children.
      const found = pictureFromMp4(bytes, type === 'meta' ? cursor + 12 : cursor + 8, cursor + size);
      if (found) return found;
    }
    cursor += size;
  }
  return null;
}

/** Cover art embedded in an audio file, as a blob URL, or `null` when it has none. */
export async function loadAudioCover(source: string): Promise<string | null> {
  const head = await readSlice(source, 0, SCAN_BYTES - 1);
  let picture = pictureFromId3(head.bytes);
  if (!picture && ascii(head.bytes, 4, 4) === 'ftyp') {
    picture = pictureFromMp4(head.bytes, 0, head.bytes.length);
    // A non-faststart MP4 keeps its metadata at the end of the file.
    if (!picture && head.total && head.total > SCAN_BYTES) {
      const tail = await readSlice(source, head.total - SCAN_BYTES, head.total - 1);
      picture = pictureFromMp4(tail.bytes, 0, tail.bytes.length);
    }
  }
  if (!picture || picture.data.length === 0) return null;
  return URL.createObjectURL(new Blob([new Uint8Array(picture.data)], { type: picture.mime }));
}

/** One frame of a video, as a data URL, or `null` when the browser cannot read it. */
export function captureVideoPoster(source: string): Promise<string | null> {
  return new Promise(resolve => {
    const video = document.createElement('video');
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), 10_000);

    // Seeking before the first frame is decoded leaves the canvas empty, so the
    // jump waits for a ready state that actually holds a picture.
    const seekToFrame = () => {
      if (video.readyState < 2) return;
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      video.currentTime = duration > 0 ? Math.min(Math.max(duration * 0.1, 0.1), 3) : 0.1;
    };

    video.addEventListener('error', () => finish(null));
    video.addEventListener('loadedmetadata', seekToFrame);
    video.addEventListener('loadeddata', seekToFrame);
    video.addEventListener('seeked', () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext('2d');
        if (!context || !canvas.width || !canvas.height) {
          finish(null);
          return;
        }
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL('image/jpeg', 0.75));
      } catch {
        finish(null);
      }
    });

    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.preload = 'auto';
    video.src = source;
  });
}
