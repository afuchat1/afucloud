import assert from "node:assert/strict";
import test from "node:test";
import { ffmpegArgs, transcodeRequiredFields } from "../src/transcode.mjs";

test("a video keeps its resolution and becomes H.264 in MP4", () => {
  const args = ffmpegArgs({ inputPath: "in.mov", outputPath: "out.mp4", mediaKind: "video" });
  assert.deepEqual(args.slice(0, 2), ["-y", "-i"]);
  assert.equal(args[2], "in.mov");
  assert.ok(args.includes("libx264"));
  assert.equal(args[args.indexOf("-crf") + 1], "26");
  // The only filter rounds an odd side to an even pixel; it never resizes.
  const filter = args[args.indexOf("-vf") + 1];
  assert.equal(filter, "scale=trunc(iw/2)*2:trunc(ih/2)*2");
  assert.ok(!/\b\d{2,4}:-?\d/.test(filter), "no width or height is set");
  assert.equal(args[args.length - 1], "out.mp4");
});

test("a recording is encoded to AAC without touching the picture", () => {
  const args = ffmpegArgs({ inputPath: "in.wav", outputPath: "out.m4a", mediaKind: "audio" });
  assert.ok(args.includes("-vn"));
  assert.equal(args[args.indexOf("-c:a") + 1], "aac");
  assert.ok(!args.includes("-vf"));
  assert.equal(args[args.length - 1], "out.m4a");
});

test("an oversized image becomes WebP at its uploaded dimensions", () => {
  const args = ffmpegArgs({ inputPath: "in.png", outputPath: "out.webp", mediaKind: "image" });
  assert.deepEqual(args.slice(0, 3), ["-y", "-i", "in.png"]);
  assert.equal(args[args.indexOf("-c:v") + 1], "libwebp");
  // No scale or crop filter: the picture keeps every pixel it arrived with.
  assert.ok(!args.includes("-vf"));
  assert.ok(!args.includes("-s"));
  assert.equal(args[args.length - 1], "out.webp");
});

test("a job without its signed URLs is refused", () => {
  for (const field of ["transcodeId", "projectId", "sourceUrl", "uploadUrl", "storageKey", "mediaKind", "callbackUrl", "callbackToken"]) {
    assert.ok(transcodeRequiredFields.includes(field), `${field} is required`);
  }
});
