import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_TRANSCODE_BYTES,
  MAX_WORKER_IMAGE_BYTES,
  planIncludesTranscode,
  shouldTranscode,
  transcodeObjectKey,
  transcodeTarget,
} from "../src/transcode.ts";

test("a video and a recording are sent to the transcoder", () => {
  assert.deepEqual(transcodeTarget("video/mp4", "video"), { kind: "video", format: "mp4", mimeType: "video/mp4" });
  assert.deepEqual(transcodeTarget("audio/mpeg", "audio"), { kind: "audio", format: "m4a", mimeType: "audio/mp4" });
});

test("the content type is used when the stored kind says nothing", () => {
  assert.equal(transcodeTarget("video/quicktime", "file")?.kind, "video");
  assert.equal(transcodeTarget("audio/webm", null)?.kind, "audio");
});

test("an image is compressed on the server, an archive or document is not", () => {
  assert.deepEqual(transcodeTarget("image/jpeg", "image"), {
    kind: "image",
    format: "webp",
    mimeType: "image/webp",
  });
  assert.equal(transcodeTarget("image/png", "image")?.kind, "image");
  assert.equal(transcodeTarget("application/zip", "file"), null);
  assert.equal(transcodeTarget("application/pdf", "file"), null);
  assert.equal(transcodeTarget("image/gif", "image"), null);
});

test("only an image too large for the Worker's codec reaches the server", () => {
  assert.equal(shouldTranscode("image/jpeg", "image", MAX_WORKER_IMAGE_BYTES), false);
  assert.equal(shouldTranscode("image/jpeg", "image", MAX_WORKER_IMAGE_BYTES + 1), true);
  assert.equal(shouldTranscode("image/png", "image", 40 * 1024 * 1024), true);
  assert.equal(shouldTranscode("image/png", "image", MAX_TRANSCODE_BYTES + 1), false);
});

test("a file the server cannot safely handle is left alone", () => {
  assert.equal(shouldTranscode("video/mp4", "video", 8 * 1024 * 1024), true);
  assert.equal(shouldTranscode("video/mp4", "video", MAX_TRANSCODE_BYTES + 1), false);
  assert.equal(shouldTranscode("video/mp4", "video", 0), false);
});

test("transcoding is the part of compression a paid plan buys", () => {
  for (const paid of ["standard", "pro", "platinum", "business", "agency", "Starter"]) {
    assert.equal(planIncludesTranscode(paid), true, `${paid} includes transcoding`);
  }
  for (const free of ["free", "", null, undefined, "enterprise"]) {
    assert.equal(planIncludesTranscode(free), false, `${free} does not include transcoding`);
  }
});

test("the transcoded copy never overwrites the upload", () => {
  assert.equal(
    transcodeObjectKey("user/project/clip.mov", "mp4"),
    "user/project/clip-compressed.mp4",
  );
  assert.notEqual(transcodeObjectKey("user/project/clip.mp4", "mp4"), "user/project/clip.mp4");
});
