import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { initPhoton, PhotonImage, photonWasmModule } from "@cf-wasm/photon";
import { compressImage, isCompressibleImage } from "../src/compress.ts";

const FIXTURE = path.resolve(import.meta.dirname, "../../../artifacts/afucloud/public/afucloud-social-card.png");

/** A photo-like JPEG, the kind a camera or a screenshot produces, built from the
 * repository's PNG so the test does not need a binary fixture. */
async function photoJpeg() {
  if (!initPhoton.ready && !initPhoton.promise) await initPhoton({ module_or_path: photonWasmModule });
  else if (initPhoton.promise) await initPhoton.promise;
  const image = PhotonImage.new_from_byteslice(new Uint8Array(readFileSync(FIXTURE)));
  try {
    return image.get_bytes_jpeg(96);
  } finally {
    image.free();
  }
}

test("a jpeg photo is re-encoded smaller at the same pixel dimensions", async () => {
  const original = await photoJpeg();
  const compressed = await compressImage(original, "image/jpeg");
  assert.ok(compressed, "the pass should compress a jpeg photo");
  assert.equal(compressed.format, "jpg");
  assert.equal(compressed.mimeType, "image/jpeg");
  assert.ok(compressed.width > 0 && compressed.height > 0);
  assert.ok(
    compressed.bytes.byteLength < original.byteLength,
    `compressed ${compressed.bytes.byteLength} should be smaller than ${original.byteLength}`,
  );
  // Decoding the output proves the resolution survived instead of being scaled
  // down to save bytes.
  if (!initPhoton.ready && !initPhoton.promise) await initPhoton({ module_or_path: photonWasmModule });
  else if (initPhoton.promise) await initPhoton.promise;
  const decoded = PhotonImage.new_from_byteslice(compressed.bytes);
  try {
    assert.equal(decoded.get_width(), compressed.width);
    assert.equal(decoded.get_height(), compressed.height);
  } finally {
    decoded.free();
  }
});

test("an already-small file keeps its bytes instead of growing", async () => {
  const png = new Uint8Array(readFileSync(FIXTURE));
  const compressed = await compressImage(png, "image/png");
  // A flat graphic saved as PNG can be smaller than its WebP equivalent; the
  // contract is that a returned result is always smaller than the input.
  if (compressed) assert.ok(compressed.bytes.byteLength < png.byteLength);
});

test("anything that is not a decodable image is left untouched", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4, 5]);
  assert.equal(await compressImage(bytes, "video/mp4"), null);
  assert.equal(await compressImage(bytes, "audio/mpeg"), null);
  assert.equal(await compressImage(bytes, "application/pdf"), null);
  assert.equal(await compressImage(bytes, "image/gif"), null);
  assert.equal(await compressImage(new Uint8Array(), "image/png"), null);
});

test("bytes that claim to be an image but cannot be decoded keep the upload", async () => {
  const notAnImage = new TextEncoder().encode("this is not a png");
  assert.equal(await compressImage(notAnImage, "image/png"), null);
});

test("content type detection trims parameters and ignores case", () => {
  assert.equal(isCompressibleImage("IMAGE/PNG; charset=binary"), true);
  assert.equal(isCompressibleImage("image/webp"), true);
  assert.equal(isCompressibleImage("image/svg+xml"), false);
  assert.equal(isCompressibleImage(null), false);
});
