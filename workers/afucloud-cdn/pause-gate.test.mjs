import assert from "node:assert/strict";
import test from "node:test";

import cdnWorker, { projectIdFromPath } from "./src/index.ts";

/**
 * The API worker writes `paused/{projectId}.json` when a project is paused (see
 * artifacts/cf-worker/src/lib/project-pause-marker.ts). The two workers share no
 * code, so this test pins the key the CDN reads.
 */
const pausedMarkerKey = (projectId) => `paused/${projectId}.json`;

function fakeBucket({ marker = null, body = "image-bytes" } = {}) {
  const requestedKeys = [];
  const bytes = new TextEncoder().encode(body);
  const object = {
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
    size: bytes.length,
    etag: "etag",
    httpEtag: '"etag"',
    uploaded: new Date(),
    httpMetadata: { cacheControl: "public, max-age=300" },
    writeHttpMetadata(headers) {
      headers.set("Content-Type", "image/png");
    },
  };
  return {
    requestedKeys,
    head: async (key) => {
      requestedKeys.push(key);
      return key === marker ? object : null;
    },
    get: async (key) => {
      requestedKeys.push(key);
      return key === marker ? null : object;
    },
  };
}

const imagePath = "/cloud/images/user-1/project-1/image-1.png";

test("a paused project's images are refused by the CDN", async () => {
  const bucket = fakeBucket({ marker: pausedMarkerKey("project-1") });
  const response = await cdnWorker.fetch(new Request(`https://cdn.afuchat.com${imagePath}`), {
    IMAGES_BUCKET: bucket,
  });

  assert.equal(response.status, 402);
  assert.equal(response.headers.get("X-AfuCloud-Project-Paused"), "1");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.match(await response.text(), /paused/i);
  assert.ok(
    bucket.requestedKeys.includes(pausedMarkerKey("project-1")),
    "the CDN checks the marker beside the project's images",
  );
});

test("an active project's images still serve", async () => {
  const bucket = fakeBucket({ marker: pausedMarkerKey("another-project") });
  const response = await cdnWorker.fetch(new Request(`https://cdn.afuchat.com${imagePath}`), {
    IMAGES_BUCKET: bucket,
  });

  assert.equal(response.status, 200);
  assert.equal(await response.text(), "image-bytes");
});

test("the marker is the project's own, so one paused project never blocks another", async () => {
  assert.notEqual(pausedMarkerKey("project-1"), pausedMarkerKey("project-2"));
  assert.equal(pausedMarkerKey("project-1"), "paused/project-1.json");
});

test("storage objects are not gated by a project's pause", async () => {
  const bucket = fakeBucket({ marker: pausedMarkerKey("container-1") });
  const response = await cdnWorker.fetch(
    new Request("https://cdn.afuchat.com/cloud/object/user-1/container-1/file.txt"),
    { IMAGES_BUCKET: bucket },
  );

  assert.equal(response.status, 200);
  assert.equal(bucket.requestedKeys.some(key => key.startsWith("paused/")), false);
});

test("a paused project's audio and video are refused too", async () => {
  const bucket = fakeBucket({ marker: pausedMarkerKey("project-1") });
  const response = await cdnWorker.fetch(
    new Request("https://cdn.afuchat.com/cloud/media/user-1/project-1/track.mp3"),
    { IMAGES_BUCKET: bucket },
  );

  assert.equal(response.status, 402);
  assert.equal(response.headers.get("X-AfuCloud-Project-Paused"), "1");
});

test("only media-library paths carry a project, so only they are checked", () => {
  assert.equal(projectIdFromPath(imagePath), "project-1");
  assert.equal(projectIdFromPath("/cloud/media/user-1/project-1/track.mp3"), "project-1");
  assert.equal(projectIdFromPath("/cloud/object/user-1/container-1/file.txt"), null);
  assert.equal(projectIdFromPath("/cloud/images/user-1"), null);
  assert.equal(projectIdFromPath("/healthz"), null);
});
