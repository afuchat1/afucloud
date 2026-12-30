import { Router, type IRouter } from "express";
import { eq, and } from "drizzle-orm";
import { db, imagesTable } from "@workspace/db";
import { deleteObject } from "../lib/storage";
import { transcodeRunner } from "../lib/transcode-dispatch";

/**
 * Callbacks from the AfuCloud runner. Token-authenticated with the same shared
 * runner secret the build callback uses; never reachable as a browser endpoint.
 */
const router: IRouter = Router();

router.post("/v1/internal/transcode-callback", async (req, res): Promise<void> => {
  const runner = transcodeRunner();
  if (!runner) {
    res.status(503).json({ error: "Transcoding callbacks are not configured." });
    return;
  }
  if ((req.header("authorization") ?? "") !== `Bearer ${runner.token}`) {
    res.status(401).json({ error: "Transcoder authentication failed." });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const imageId = typeof body.transcodeId === "string" ? body.transcodeId : null;
  const projectId = typeof body.projectId === "string" ? body.projectId : null;
  if (!imageId || !projectId) {
    res.status(400).json({ error: "The media and project identifiers are required." });
    return;
  }

  const [image] = await db.select().from(imagesTable)
    .where(and(eq(imagesTable.id, imageId), eq(imagesTable.projectId, projectId))).limit(1);
  if (!image) {
    res.status(404).json({ error: "Image not found" });
    return;
  }
  // A transcode that was not smaller, or that failed, leaves the upload as sent.
  if (body.ok !== true || body.skipped === true) {
    res.json({ ok: true, applied: false });
    return;
  }
  const storedBytes = Number(body.storedBytes);
  const storedKey = typeof body.storageKey === "string" && body.storageKey ? body.storageKey : null;
  if (!storedKey || !Number.isFinite(storedBytes) || storedBytes <= 0) {
    res.status(400).json({ error: "The transcoded file was not reported correctly." });
    return;
  }
  if (storedBytes >= image.size) {
    res.json({ ok: true, applied: false });
    return;
  }

  const format = storedKey.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || image.format;
  const updates: Record<string, unknown> = {
    storageKey: storedKey,
    size: storedBytes,
    originalSize: Number(body.originalBytes ?? image.originalSize ?? image.size) || image.size,
    compression: format,
    format,
    mimeType: typeof body.contentType === "string" && body.contentType ? body.contentType : image.mimeType,
  };
  const width = Number(body.width);
  const height = Number(body.height);
  if (Number.isFinite(width) && width > 0) updates.width = width;
  if (Number.isFinite(height) && height > 0) updates.height = height;

  await db.update(imagesTable).set(updates).where(eq(imagesTable.id, imageId));
  // The upload is only removed once the smaller copy is recorded.
  if (image.storageKey !== storedKey) deleteObject(image.storageKey).catch(() => {});
  res.json({ ok: true, applied: true });
});

export default router;
