import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import cdnWorker, { objectKeyFromPath } from "./src/index.ts";
import { publicStorageObjectUrl as apiStorageObjectUrl } from "../../artifacts/api-server/src/lib/public-storage-url.ts";
import { publicStorageObjectUrl as workerStorageObjectUrl } from "../../artifacts/cf-worker/src/lib/public-storage-url.ts";
import { getStorageFileUrl, resolveImageUrl, resolveStorageObjectUrl } from "../../artifacts/afucloud/src/lib/api-base.ts";

test("API and production Worker generate the canonical object bucket URL", () => {
  const objectKey = "containers/user-id/container-id/folder/my file.png";
  const expected = "https://cdn.afuchat.com/cloud/object/user-id/container-id/folder/my%20file.png";

  assert.equal(apiStorageObjectUrl(objectKey, null), expected);
  assert.equal(workerStorageObjectUrl(objectKey, null), expected);
  assert.equal(apiStorageObjectUrl(objectKey, "cdn.afuchat.com"), expected);
  assert.equal(workerStorageObjectUrl(objectKey, "img.afuchat.com"), expected);
});

test("file object links always use the canonical public CDN URL", () => {
  const objectKey = "containers/user-id/container-id/file.bin";
  assert.equal(
    apiStorageObjectUrl(objectKey, "assets.example.com"),
    "https://cdn.afuchat.com/cloud/object/user-id/container-id/file.bin",
  );
  assert.equal(
    workerStorageObjectUrl(objectKey, "assets.example.com"),
    "https://cdn.afuchat.com/cloud/object/user-id/container-id/file.bin",
  );
});

test("storage file previews and copied links normalize old API/storage paths to the CDN", () => {
  const expected = "https://cdn.afuchat.com/cloud/object/user-id/container-id/file%20name.png";
  assert.equal(
    resolveStorageObjectUrl("/api/v1/storage/containers%2Fuser-id%2Fcontainer-id%2Ffile%20name.png"),
    expected,
  );
  assert.equal(
    resolveStorageObjectUrl("https://cdn.afuchat.com/cloud/storage/user-id/container-id/file%20name.png"),
    expected,
  );
  assert.equal(resolveStorageObjectUrl(expected), expected);
});

test("image URLs always resolve to the public CDN, never the storage endpoint", () => {
  const key = "user-id/project-id/image-id.jpg";
  const expected = "https://cdn.afuchat.com/cloud/images/user-id/project-id/image-id.jpg";
  const encoded = encodeURIComponent(key);

  assert.equal(resolveImageUrl(`/v1/storage/${encoded}`), expected);
  assert.equal(resolveImageUrl(`/api/v1/storage/${encoded}`), expected);
  assert.equal(resolveImageUrl(`/afucloud/v1/storage/${encoded}`), expected);
  assert.equal(resolveImageUrl(`https://api.afuchat.com/api/v1/storage/${encoded}`), expected);
  assert.equal(getStorageFileUrl(key), expected);
});

test("image previews remain on the image CDN path, not the API gateway", () => {
  const imageUrl = "https://cdn.afuchat.com/cloud/images/user-id/project-id/image-id.png";
  assert.equal(resolveImageUrl("https://api.afuchat.com/cloud/images/user-id/project-id/image-id.png"), imageUrl);
  assert.equal(resolveImageUrl("/api/cloud/images/user-id/project-id/image-id.png"), imageUrl);
  assert.equal(objectKeyFromPath("/cloud/images/user-id/project-id/image-id.png"), "user-id/project-id/image-id.png");
});

test("video, audio and file uploads use their own /cloud/media namespace", async () => {
  const { getPublicUrl: workerPublicUrl } = await import("../../artifacts/cf-worker/src/lib/storage.ts");

  assert.equal(
    workerPublicUrl("user-id/project-id/track.mp3", "audio"),
    "https://cdn.afuchat.com/cloud/media/user-id/project-id/track.mp3",
  );
  assert.equal(
    workerPublicUrl("user-id/project-id/clip.mp4", "video"),
    "https://cdn.afuchat.com/cloud/media/user-id/project-id/clip.mp4",
  );
  assert.equal(
    workerPublicUrl("user-id/project-id/report.pdf", "file"),
    "https://cdn.afuchat.com/cloud/media/user-id/project-id/report.pdf",
  );
  assert.equal(
    workerPublicUrl("user-id/project-id/photo.jpg", "image"),
    "https://cdn.afuchat.com/cloud/images/user-id/project-id/photo.jpg",
  );
  assert.equal(
    workerPublicUrl("user-id/project-id/photo.jpg"),
    "https://cdn.afuchat.com/cloud/images/user-id/project-id/photo.jpg",
  );

  // Media keys live beside image keys in the bucket, so both paths read the same object.
  assert.equal(objectKeyFromPath("/cloud/media/user-id/project-id/track.mp3"), "user-id/project-id/track.mp3");
  assert.equal(objectKeyFromPath("/cloud/media/../private.txt"), null);
});

test("audio files resolve to the media namespace, never the image one", () => {
  const audioKey = "user-id/project-id/track.mp3";
  const expected = "https://cdn.afuchat.com/cloud/media/user-id/project-id/track.mp3";
  const encoded = encodeURIComponent(audioKey);

  // A storage key or storage-endpoint path for audio resolves to /cloud/media.
  assert.equal(getStorageFileUrl(audioKey), expected);
  assert.equal(resolveImageUrl(`/v1/storage/${encoded}`), expected);
  assert.equal(resolveImageUrl(`/api/v1/storage/${encoded}`), expected);
  assert.equal(resolveImageUrl(`/afucloud/v1/storage/${encoded}`), expected);
  // An audio URL that arrived under the image namespace is corrected, so one
  // file always has one public URL structure.
  assert.equal(resolveImageUrl("https://cdn.afuchat.com/cloud/images/user-id/project-id/track.mp3"), expected);
  assert.equal(resolveImageUrl("/api/cloud/images/user-id/project-id/track.mp3"), expected);
  assert.equal(resolveStorageObjectUrl("https://api.afuchat.com/cloud/images/user-id/project-id/track.mp3"), expected);

  // Video and documents take the same namespace; images keep theirs.
  assert.equal(
    getStorageFileUrl("user-id/project-id/clip.mp4"),
    "https://cdn.afuchat.com/cloud/media/user-id/project-id/clip.mp4",
  );
  assert.equal(
    getStorageFileUrl("user-id/project-id/report.pdf"),
    "https://cdn.afuchat.com/cloud/media/user-id/project-id/report.pdf",
  );
  assert.equal(
    getStorageFileUrl("user-id/project-id/photo.webp"),
    "https://cdn.afuchat.com/cloud/images/user-id/project-id/photo.webp",
  );
  assert.equal(
    resolveImageUrl("https://cdn.afuchat.com/cloud/media/user-id/project-id/photo.webp"),
    "https://cdn.afuchat.com/cloud/images/user-id/project-id/photo.webp",
  );

  // Both namespaces read the same bucket object, so the corrected URL still serves.
  assert.equal(objectKeyFromPath("/cloud/media/user-id/project-id/track.mp3"), audioKey);
});

test("the CDN worker reads objects from the R2 container prefix", async () => {
  let requestedKey = "";
  const objectBody = new TextEncoder().encode("bucket object");
  const response = await cdnWorker.fetch(
    new Request("https://cdn.afuchat.com/cloud/object/user-id/container-id/file.txt"),
    {
      IMAGES_BUCKET: {
        head: async () => null,
        get: async (key) => {
          requestedKey = key;
          return {
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(objectBody);
                controller.close();
              },
            }),
            size: objectBody.length,
            etag: "test-etag",
            httpEtag: '"test-etag"',
            uploaded: new Date(),
            httpMetadata: { cacheControl: "public, max-age=300" },
            writeHttpMetadata(headers) {
              headers.set("Content-Type", "text/plain");
            },
          };
        },
      },
    },
  );

  assert.equal(requestedKey, "containers/user-id/container-id/file.txt");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "bucket object");
});

test("legacy storage URLs remain readable while new files use /cloud/object", () => {
  assert.equal(
    objectKeyFromPath("/cloud/storage/user-id/container-id/file.txt"),
    "containers/user-id/container-id/file.txt",
  );
  assert.equal(
    objectKeyFromPath("/cloud/object/user-id/container-id/file.txt"),
    "containers/user-id/container-id/file.txt",
  );
  assert.equal(objectKeyFromPath("/cloud/object/../private.txt"), null);
});

test("Cloudflare routes keep /cloud/* on the CDN worker, not the API gateway", async () => {
  const cdnConfig = await readFile(new URL("./wrangler.toml", import.meta.url), "utf8");
  const apiGatewayConfig = await readFile(new URL("../api-gateway/wrangler.toml", import.meta.url), "utf8");
  const productApiConfig = await readFile(
    new URL("../../artifacts/cf-worker/wrangler.toml", import.meta.url),
    "utf8",
  );

  assert.match(cdnConfig, /pattern = "cdn\.afuchat\.com\/cloud\/\*"/);
  assert.doesNotMatch(apiGatewayConfig, /cdn\.afuchat\.com/);
  assert.doesNotMatch(productApiConfig, /cdn\.afuchat\.com/);
});
