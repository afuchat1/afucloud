import { Hono } from "hono";
import type { Env } from "../types";
import { createDbClient } from "../lib/db";
import { buildRunnerToken } from "../lib/build-dispatch";
import { deleteObject } from "../lib/storage";

/**
 * Endpoints the AfuCloud runner calls back into. They are never used by a
 * browser: the shared runner token authenticates them, exactly as the hosting
 * build callback does.
 */
const internal = new Hono<{ Bindings: Env }>();

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

internal.post("/transcode-callback", async (c) => {
  const runnerToken = buildRunnerToken(c.env);
  if (!runnerToken) return c.json({ error: "Transcoding callbacks are not configured." }, 503);
  if ((c.req.header("authorization") ?? "") !== `Bearer ${runnerToken}`) {
    return c.json({ error: "Transcoder authentication failed." }, 401);
  }
  const body = asRecord(await c.req.json().catch(() => ({})));
  const imageId = typeof body?.transcodeId === "string" && body.transcodeId ? body.transcodeId : null;
  const projectId = typeof body?.projectId === "string" && body.projectId ? body.projectId : null;
  if (!imageId || !projectId) {
    return c.json({ error: "The media and project identifiers are required." }, 400);
  }

  const db = createDbClient(c.env);
  const image = await db.getImage(imageId, projectId);
  if (!image) return c.json({ error: "Image not found" }, 404);

  // A transcode that was not smaller, or that failed, leaves the upload exactly
  // as the user sent it.
  if (body?.ok !== true || body?.skipped === true) {
    return c.json({ ok: true, applied: false });
  }
  const storedBytes = Number(body.storedBytes);
  const storedKey = typeof body.storageKey === "string" && body.storageKey ? body.storageKey : null;
  if (!storedKey || !Number.isFinite(storedBytes) || storedBytes <= 0) {
    return c.json({ error: "The transcoded file was not reported correctly." }, 400);
  }
  if (storedBytes >= Number(image.size ?? Number.MAX_SAFE_INTEGER)) {
    return c.json({ ok: true, applied: false });
  }

  const format = storedKey.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || image.format;
  const updates: Record<string, unknown> = {
    storage_key: storedKey,
    size: storedBytes,
    // What arrived is kept so the saving stays measured, not estimated.
    original_size: Number(body.originalBytes ?? image.original_size ?? image.size) || image.size,
    compression: format,
    format,
    mime_type: typeof body.contentType === "string" && body.contentType ? body.contentType : image.mime_type,
  };
  const width = Number(body.width);
  const height = Number(body.height);
  if (Number.isFinite(width) && width > 0) updates.width = width;
  if (Number.isFinite(height) && height > 0) updates.height = height;

  const updated = await db.updateImage(imageId, updates);
  if (!updated) return c.json({ error: "Image not found" }, 404);
  // The upload is only removed once the smaller copy is recorded.
  if (image.storage_key !== storedKey) {
    await deleteObject(image.storage_key, c.env).catch((error) =>
      console.error("[AfuCloud Images] could not remove the transcoded source", error instanceof Error ? error.message : "unknown error"),
    );
  }
  return c.json({ ok: true, applied: true });
});

export default internal;
