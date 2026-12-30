import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * The transcoder half of the runner: it fetches an upload, re-encodes it with
 * ffmpeg at the resolution it arrived with, and writes the smaller file back to
 * storage through the presigned URL the API handed it. Video becomes H.264 MP4,
 * audio becomes AAC in an MP4 container.
 *
 * The upload is never overwritten. The result goes to its own key, the API is
 * told the measured size, and only then does the API switch the library entry
 * over — so a failed or unhelpful transcode can never lose a file.
 */

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
const downloadTimeoutMs = 10 * 60_000;
const ffmpegTimeoutMs = 30 * 60_000;
const uploadTimeoutMs = 10 * 60_000;

export const transcodeRequiredFields = [
  "transcodeId",
  "projectId",
  "sourceUrl",
  "uploadUrl",
  "storageKey",
  "mediaKind",
  "callbackUrl",
  "callbackToken",
];

/**
 * ffmpeg arguments for one job. `scale=trunc(iw/2)*2:trunc(ih/2)*2` is not a
 * resize: it only rounds an odd width or height to the nearest even pixel,
 * which H.264 requires, so the picture keeps the resolution it was uploaded at.
 */
export function ffmpegArgs({ inputPath, outputPath, mediaKind }) {
  if (mediaKind === "audio") {
    return ["-y", "-i", inputPath, "-vn", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", outputPath];
  }
  // An image only reaches the server when it is too large for the Worker's own
  // codec. libwebp keeps every pixel and any transparency, and no scale filter
  // is passed, so the picture keeps the dimensions it was uploaded at.
  if (mediaKind === "image") {
    return ["-y", "-i", inputPath, "-c:v", "libwebp", "-quality", "75", "-compression_level", "6", outputPath];
  }
  return [
    "-y",
    "-i",
    inputPath,
    "-c:v", "libx264",
    "-preset", "medium",
    "-crf", "26",
    "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
    "-c:a", "aac",
    "-b:a", "128k",
    "-movflags", "+faststart",
    outputPath,
  ];
}

function run(command, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        error.log = String(stderr ?? "").split("\n").slice(-8).join("\n");
        reject(error);
        return;
      }
      resolve(String(stdout ?? ""));
    });
  });
}

/** Width and height of the first video stream, as ffprobe reports them. */
export async function probeDimensions(filePath) {
  try {
    const output = await run(
      FFPROBE,
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", filePath],
      30_000,
    );
    const [width, height] = output.trim().split(",").map(Number);
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    return { width, height };
  } catch {
    return null;
  }
}

async function download(url, destination) {
  const response = await fetch(url, { signal: AbortSignal.timeout(downloadTimeoutMs) });
  if (!response.ok || !response.body) throw new Error(`Could not read the uploaded file (${response.status}).`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
  const written = await stat(destination);
  if (written.size === 0) throw new Error("The uploaded file was empty.");
  return written.size;
}

async function upload(url, filePath, contentType) {
  const bytes = await readFile(filePath);
  const response = await fetch(url, {
    method: "PUT",
    headers: { "content-type": contentType },
    body: bytes,
    signal: AbortSignal.timeout(uploadTimeoutMs),
  });
  if (!response.ok) throw new Error(`Could not store the transcoded file (${response.status}).`);
  return bytes.byteLength;
}

async function postCallback(job, payload) {
  try {
    const response = await fetch(job.callbackUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${job.callbackToken}`,
      },
      body: JSON.stringify({
        transcodeId: job.transcodeId,
        projectId: job.projectId,
        organizationId: job.organizationId,
        storageKey: job.storageKey,
        ...payload,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      console.error(`[build-runner] transcode callback for ${job.transcodeId} returned ${response.status}`);
    }
  } catch (error) {
    console.error(`[build-runner] transcode callback for ${job.transcodeId} failed: ${error?.message ?? error}`);
  }
}

export async function runTranscode(job, { log = () => {} } = {}) {
  const label = `[build-runner] transcode ${job.transcodeId}`;
  const workDir = await mkdtemp(path.join(tmpdir(), "afu-transcode-"));
  try {
    const inputPath = path.join(workDir, "input");
    const outputExtension = job.mediaKind === "audio" ? "m4a" : job.mediaKind === "image" ? "webp" : "mp4";
    const outputPath = path.join(workDir, `output.${outputExtension}`);

    log(`downloading ${job.transcodeId}`);
    const originalBytes = await download(job.sourceUrl, inputPath);

    log(`encoding ${job.transcodeId} (${originalBytes} bytes)`);
    await run(FFMPEG, ffmpegArgs({ inputPath, outputPath, mediaKind: job.mediaKind }), ffmpegTimeoutMs);

    const encoded = await stat(outputPath);
    // Only a genuinely smaller file is worth switching to. An upload that is
    // already efficiently encoded stays exactly as the user sent it.
    if (encoded.size === 0 || encoded.size >= originalBytes) {
      log(`${label}: kept the original (${originalBytes} bytes, re-encoded ${encoded.size})`);
      await postCallback(job, {
        ok: true,
        skipped: true,
        originalBytes,
        reason: "the re-encoded copy was not smaller",
      });
      return { skipped: true, originalBytes, storedBytes: originalBytes };
    }

    const dimensions = job.mediaKind === "audio" ? null : await probeDimensions(outputPath);
    log(`uploading ${job.transcodeId} (${encoded.size} bytes)`);
    const storedBytes = await upload(job.uploadUrl, outputPath, job.contentType);
    await postCallback(job, {
      ok: true,
      skipped: false,
      originalBytes,
      storedBytes,
      width: dimensions?.width ?? null,
      height: dimensions?.height ?? null,
    });
    log(`${label}: ${originalBytes} -> ${storedBytes} bytes`);
    return { skipped: false, originalBytes, storedBytes };
  } catch (error) {
    const errorMessage = String(error?.message ?? error).slice(0, 500);
    console.error(`${label}: failed: ${errorMessage}`);
    await postCallback(job, { ok: false, errorMessage });
    return { ok: false, errorMessage };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
