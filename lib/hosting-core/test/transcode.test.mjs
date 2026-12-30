import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_TRANSCODE_BYTES,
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

test("an image, an archive or a document is not transcoded", () => {
  assert.equal(transcodeTarget("image/jpeg", "image"), null);
  assert.equal(transcodeTarget("application/zip", "file"), null);
  assert.equal(transcodeTarget("application/pdf", "file"), null);
});

test("a file the server cannot safely handle is left alone", () => {
  assert.equal(shouldTranscode("video/mp4", "video", 8 * 1024 * 1024), true);
  assert.equal(shouldTranscode("video/mp4", "video", MAX_TRANSCODE_BYTES + 1), false);
  assert.equal(shouldTranscode("video/mp4", "video", 0), false);
  assert.equal(shouldTranscode("image/png", "image", 1024), false);
});

test("the transcoded copy never overwrites the upload", () => {
  assert.equal(
    transcodeObjectKey("user/project/clip.mov", "mp4"),
    "user/project/clip-compressed.mp4",
  );
  assert.notEqual(transcodeObjectKey("user/project/clip.mp4", "mp4"), "user/project/clip.mp4");
});
