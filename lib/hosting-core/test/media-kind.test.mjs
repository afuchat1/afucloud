import assert from "node:assert/strict";
import test from "node:test";

import { mediaKindFor } from "../src/media-kind.ts";

test("a content type decides the kind of a file", () => {
  assert.equal(mediaKindFor("image/jpeg", "photo.jpg"), "image");
  assert.equal(mediaKindFor("video/mp4", "clip.mp4"), "video");
  assert.equal(mediaKindFor("audio/mpeg", "song.mp3"), "audio");
  assert.equal(mediaKindFor("application/pdf", "invoice.pdf"), "file");
});

test("a content type with parameters is still read", () => {
  assert.equal(mediaKindFor("video/webm; codecs=vp9", "clip.webm"), "video");
  assert.equal(mediaKindFor(" Audio/WAV ; rate=16000", "take.wav"), "audio");
});

test("an unhelpful content type falls back to the extension", () => {
  // Browsers send application/octet-stream for many formats, so the name is the
  // only thing left that says what the file is.
  assert.equal(mediaKindFor("application/octet-stream", "recording.m4a"), "audio");
  assert.equal(mediaKindFor("application/octet-stream", "holiday.MOV"), "video");
  assert.equal(mediaKindFor("application/octet-stream", "logo.PNG"), "image");
  assert.equal(mediaKindFor("", "archive.zip"), "file");
  assert.equal(mediaKindFor(null, "notes.txt"), "file");
});

test("a file with no recognisable type or name is a plain file", () => {
  assert.equal(mediaKindFor(undefined, "Makefile"), "file");
  assert.equal(mediaKindFor(null, null), "file");
  assert.equal(mediaKindFor("application/zip", "bundle.zip"), "file");
  assert.equal(mediaKindFor("application/octet-stream", "no-extension"), "file");
});
