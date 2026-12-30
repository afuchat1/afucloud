import { Router, type IRouter } from "express";
import { eq, and, isNull, isNotNull, sql, desc } from "drizzle-orm";
import { db, imagesTable, projectsTable } from "@workspace/db";
import { requireAuth, requireOrganization, requireProjectAuth, type AuthRequest } from "../middlewares/requireAuth";
import { generateUploadUrl, buildStorageKey, getPublicUrl, getDownloadUrl, deleteObject, readObject, putObject } from "../lib/storage";
import { compressImage } from "@workspace/hosting-core/compress";
import { planIncludesTranscode } from "@workspace/hosting-core/transcode";
import { dispatchTranscode } from "../lib/transcode-dispatch";
import { BillingError } from "../lib/billing";
import { checkUploadQuota, type UploadQuotaCheck } from "../lib/storage-quota";
import { mediaKindFor } from "@workspace/hosting-core";
import crypto from "crypto";

const router: IRouter = Router();

router.use("/v1/projects/:projectId/images", requireAuth, requireProjectAuth, requireOrganization);

/**
 * Sends a confirmed video or recording to the transcoder. It runs after the
 * response is produced, so an unreachable runner never delays or fails an
 * upload — the file simply stays as it was sent.
 */
function queueTranscode(img: typeof imagesTable.$inferSelect, organizationId: string, planKey: string) {
  // Server-side transcoding is what a paid plan buys; on Free the file stays as
  // uploaded, and images are still compressed by the Worker's own codec.
  if (!planIncludesTranscode(planKey)) return;
  dispatchTranscode({
    imageId: img.id,
    projectId: img.projectId,
    organizationId,
    storageKey: img.storageKey,
    mimeType: img.mimeType,
    mediaKind: img.mediaKind,
    size: img.size,
  }).catch((error) => {
    console.error("[AfuCloud Images] transcode dispatch failed", error instanceof Error ? error.message : "unknown error");
  });
}

function toApiImage(img: typeof imagesTable.$inferSelect) {
  const downloadName = `afuchat-${(img.originalName || img.name || "image").split(/[\\/]/).pop()!.replace(/["\\\r\n]/g, "_")}`;
  return {
    id: img.id,
    projectId: img.projectId,
    name: img.name,
    originalName: img.originalName,
    url: getPublicUrl(img.storageKey, img.mediaKind),
    publicUrl: getPublicUrl(img.storageKey, img.mediaKind),
    downloadUrl: getDownloadUrl(img.storageKey, downloadName),
    format: img.format,
    mimeType: img.mimeType,
    mediaKind: img.mediaKind,
    size: img.size,
    // The measured effect of the compression pass, identical to the Worker's
    // response: what arrived, what is stored, and what that saved.
    originalSize: img.originalSize ?? img.size,
    savedBytes: Math.max(0, (img.originalSize ?? img.size) - img.size),
    savedPercent: img.originalSize && img.originalSize > img.size
      ? Math.round(((img.originalSize - img.size) / img.originalSize) * 100)
      : 0,
    compression: img.compression ?? null,
    width: img.width,
    height: img.height,
    favorite: img.favorite,
    tags: img.tags ?? [],
    album: img.album,
    takenAt: img.takenAt?.toISOString() ?? null,
    origin: img.origin,
    deletedAt: img.deletedAt?.toISOString() ?? null,
    createdAt: img.createdAt.toISOString(),
    updatedAt: img.updatedAt?.toISOString() ?? null,
  };
}

/** Capture metadata sent by the browser after it decoded and read the file. */
function captureMetadata(takenAt: unknown, origin: unknown) {
  const parsed = takenAt ? new Date(String(takenAt)) : null;
  const validTakenAt = parsed && Number.isFinite(parsed.getTime()) ? parsed : null;
  const cleanOrigin = typeof origin === "string" ? origin.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  return { takenAt: validTakenAt, origin: cleanOrigin || null };
}

/**
 * The same compression pass the production Worker runs, so an upload behaves
 * identically whichever API receives it: an image is re-encoded at its original
 * pixel dimensions and only the smaller copy is kept. Returns the row fields the
 * pass changes; a file it cannot improve keeps the bytes it arrived with.
 */
async function compressionPatch(
  key: string,
  contentType: string | null,
  mediaKind: string,
  reportedSize: unknown,
): Promise<Record<string, unknown>> {
  const patch: Record<string, unknown> = {
    originalSize: reportedSize != null ? Number(reportedSize) : null,
  };
  if (mediaKind !== "image") return patch;
  try {
    const object = await readObject(key);
    if (!object) return patch;
    patch.originalSize = object.byteLength;
    const compressed = await compressImage(new Uint8Array(object), contentType);
    if (!compressed) {
      patch.size = object.byteLength;
      return patch;
    }
    const compressedKey = `${key.replace(/\.[a-z0-9]+$/i, "")}.${compressed.format}`;
    await putObject(compressedKey, Buffer.from(compressed.bytes), compressed.mimeType);
    if (compressedKey !== key) await deleteObject(key);
    return {
      ...patch,
      storageKey: compressedKey,
      format: compressed.format,
      mimeType: compressed.mimeType,
      width: compressed.width,
      height: compressed.height,
      size: compressed.bytes.byteLength,
      compression: compressed.format,
    };
  } catch (error) {
    // Compression never blocks an upload: the original bytes simply stay.
    console.error("[AfuCloud Images] compression skipped", error instanceof Error ? error.message : "unknown error");
    return patch;
  }
}

/** Body returned when an upload would break the account's storage plan. */
function quotaErrorBody(check: Extract<UploadQuotaCheck, { allowed: false }>) {
  return {
    error: check.error,
    upgradeRequired: true,
    tier: check.quota.planKey,
    limitBytes: check.quota.limitBytes,
    usedBytes: check.quota.usedBytes,
  };
}

/**
 * A paused project accepts nothing new. Its images are not served and its API
 * keys answer 402, so an upload into it is refused too, until the owner
 * unpauses it from the dashboard.
 */
const PAUSED_UPLOAD = {
  error: "This project is paused, so it accepts no uploads. Unpause it from the dashboard to upload again.",
  paused: true,
};

/** A project belongs to the organization, so the organization is what scopes the check. */
async function assertProjectOwner(
  projectId: string,
  organizationId: string,
  res: Parameters<Parameters<typeof router.get>[1]>[1],
): Promise<boolean> {
  const [p] = await db
    .select()
    .from(projectsTable)
    .where(and(eq(projectsTable.id, projectId), eq(projectsTable.organizationId, organizationId)))
    .limit(1);
  if (!p) {
    res.status(404).json({ error: "Project not found" });
    return false;
  }
  return true;
}

/** Uploads are refused while the project is paused: nothing new enters it. */
async function assertProjectAcceptsUploads(
  projectId: string,
  organizationId: string,
  res: Parameters<Parameters<typeof router.get>[1]>[1],
  pending?: { imageId?: unknown; key?: unknown },
): Promise<boolean> {
  const [p] = await db
    .select({ pausedAt: projectsTable.pausedAt })
    .from(projectsTable)
    .where(and(eq(projectsTable.id, projectId), eq(projectsTable.organizationId, organizationId)))
    .limit(1);
  if (!p) {
    res.status(404).json({ error: "Project not found" });
    return false;
  }
  if (p.pausedAt) {
    // The browser may already have PUT the bytes after /upload-url created the
    // row, so the refusal drops that pending upload instead of leaving orphaned
    // storage and a stale gallery entry behind.
    const imageId = typeof pending?.imageId === "string" ? pending.imageId : null;
    const key = typeof pending?.key === "string" ? pending.key : null;
    if (imageId && key) {
      const [row] = await db
        .select({ id: imagesTable.id, storageKey: imagesTable.storageKey })
        .from(imagesTable)
        .where(and(eq(imagesTable.id, imageId), eq(imagesTable.projectId, projectId)))
        .limit(1);
      if (row && row.storageKey === key) {
        await db.delete(imagesTable).where(eq(imagesTable.id, row.id));
        deleteObject(row.storageKey).catch(() => {});
      }
    }
    res.status(409).json(PAUSED_UPLOAD);
    return false;
  }
  return true;
}

// ─── List images ──────────────────────────────────────────────────────────────
router.get("/v1/projects/:projectId/images", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const projectId = req.params.projectId as string;
  if (!await assertProjectOwner(projectId, req.organizationId!, res)) return;
  const { search, tag, album, format, kind, favorite, page = "1", limit = "50" } = req.query as Record<string, string>;
  const pg = Math.max(1, parseInt(page, 10) || 1);
  const lim = Math.min(200, parseInt(limit, 10) || 50);
  const offset = (pg - 1) * lim;

  const conditions = [eq(imagesTable.projectId, projectId), isNull(imagesTable.deletedAt)];
  if (search) conditions.push(sql`${imagesTable.name} ilike ${"%" + search + "%"}`);
  if (tag) conditions.push(sql`${tag} = any(${imagesTable.tags})`);
  if (album) conditions.push(eq(imagesTable.album, album));
  if (format) conditions.push(eq(imagesTable.format, format));
  // One library holds every kind of media, so a caller can ask for only the
  // videos, the audio, or the plain files.
  if (kind) conditions.push(eq(imagesTable.mediaKind, kind));
  if (favorite === "true") conditions.push(eq(imagesTable.favorite, true));

  const images = await db.select().from(imagesTable).where(and(...conditions)).orderBy(desc(imagesTable.createdAt)).limit(lim).offset(offset);
  const [{ total }] = await db.select({ total: sql<number>`count(*)` }).from(imagesTable).where(and(...conditions));
  res.json({ images: images.map(toApiImage), total: Number(total), page: pg, limit: lim });
});

// ─── Trash: list deleted images ───────────────────────────────────────────────
// NOTE: must come BEFORE /:id to avoid "trash" matching as an image ID
router.get("/v1/projects/:projectId/images/trash", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const projectId = req.params.projectId as string;
  if (!await assertProjectOwner(projectId, req.organizationId!, res)) return;
  const images = await db
    .select()
    .from(imagesTable)
    .where(and(eq(imagesTable.projectId, projectId), isNotNull(imagesTable.deletedAt)))
    .orderBy(desc(imagesTable.deletedAt));
  res.json({ images: images.map(toApiImage), total: images.length });
});

// ─── Trash: empty (bulk permanent delete) ─────────────────────────────────────
router.delete("/v1/projects/:projectId/images/trash", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const projectId = req.params.projectId as string;
  if (!await assertProjectOwner(projectId, req.organizationId!, res)) return;
  const deleted = await db
    .delete(imagesTable)
    .where(and(eq(imagesTable.projectId, projectId), isNotNull(imagesTable.deletedAt)))
    .returning();
  // Fire-and-forget R2 deletions (don't block the response)
  Promise.allSettled(deleted.map(img => deleteObject(img.storageKey)));
  res.json({ message: `${deleted.length} images permanently deleted`, count: deleted.length });
});

// ─── Get single image ─────────────────────────────────────────────────────────
router.get("/v1/projects/:projectId/images/:id", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const { projectId, id } = req.params as { projectId: string; id: string };
  if (!await assertProjectOwner(projectId, req.organizationId!, res)) return;
  const [img] = await db.select().from(imagesTable).where(and(eq(imagesTable.id, id), eq(imagesTable.projectId, projectId))).limit(1);
  if (!img) { res.status(404).json({ error: "Image not found" }); return; }
  res.json(toApiImage(img));
});

// ─── Update image ─────────────────────────────────────────────────────────────
router.patch("/v1/projects/:projectId/images/:id", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const { projectId, id } = req.params as { projectId: string; id: string };
  if (!await assertProjectOwner(projectId, req.organizationId!, res)) return;
  const [img] = await db.select().from(imagesTable).where(and(eq(imagesTable.id, id), eq(imagesTable.projectId, projectId))).limit(1);
  if (!img) { res.status(404).json({ error: "Image not found" }); return; }
  const { name, tags, album } = req.body ?? {};
  const updates: Record<string, unknown> = {};
  if (name != null) updates.name = name;
  if (tags != null) updates.tags = tags;
  if (album !== undefined) updates.album = album;
  const [updated] = await db.update(imagesTable).set(updates).where(eq(imagesTable.id, id)).returning();
  res.json(toApiImage(updated));
});

// ─── Soft delete ──────────────────────────────────────────────────────────────
router.delete("/v1/projects/:projectId/images/:id", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const { projectId, id } = req.params as { projectId: string; id: string };
  if (!await assertProjectOwner(projectId, req.organizationId!, res)) return;
  const [updated] = await db
    .update(imagesTable)
    .set({ deletedAt: new Date() })
    .where(and(eq(imagesTable.id, id), eq(imagesTable.projectId, projectId)))
    .returning();
  if (!updated) { res.status(404).json({ error: "Image not found" }); return; }
  res.json({ message: "Image moved to trash" });
});

// ─── Toggle favorite ──────────────────────────────────────────────────────────
router.patch("/v1/projects/:projectId/images/:id/favorite", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const { projectId, id } = req.params as { projectId: string; id: string };
  if (!await assertProjectOwner(projectId, req.organizationId!, res)) return;
  const [img] = await db.select().from(imagesTable).where(and(eq(imagesTable.id, id), eq(imagesTable.projectId, projectId))).limit(1);
  if (!img) { res.status(404).json({ error: "Image not found" }); return; }
  const [updated] = await db.update(imagesTable).set({ favorite: !img.favorite }).where(eq(imagesTable.id, id)).returning();
  res.json(toApiImage(updated));
});

// ─── Restore from trash ───────────────────────────────────────────────────────
router.post("/v1/projects/:projectId/images/:id/restore", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const { projectId, id } = req.params as { projectId: string; id: string };
  if (!await assertProjectOwner(projectId, req.organizationId!, res)) return;
  const [updated] = await db
    .update(imagesTable)
    .set({ deletedAt: null })
    .where(and(eq(imagesTable.id, id), eq(imagesTable.projectId, projectId)))
    .returning();
  if (!updated) { res.status(404).json({ error: "Image not found" }); return; }
  res.json(toApiImage(updated));
});

// ─── Permanent delete (hard delete from R2 + DB) ──────────────────────────────
router.delete("/v1/projects/:projectId/images/:id/permanent", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const { projectId, id } = req.params as { projectId: string; id: string };
  if (!await assertProjectOwner(projectId, req.organizationId!, res)) return;
  const [img] = await db
    .delete(imagesTable)
    .where(and(eq(imagesTable.id, id), eq(imagesTable.projectId, projectId)))
    .returning();
  if (!img) { res.status(404).json({ error: "Image not found" }); return; }
  // Delete from R2 (fire-and-forget, don't fail if R2 is unavailable)
  deleteObject(img.storageKey).catch(() => {});
  res.json({ message: "Image permanently deleted" });
});

// ─── Get pre-signed upload URL ────────────────────────────────────────────────
router.post("/v1/projects/:projectId/images/upload-url", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const projectId = req.params.projectId as string;
  if (!await assertProjectAcceptsUploads(projectId, req.organizationId!, res)) return;
  const { filename, contentType, name, size } = req.body ?? {};
  if (!filename || !contentType) { res.status(400).json({ error: "filename and contentType are required" }); return; }
  let quotaCheck: UploadQuotaCheck;
  try {
    quotaCheck = await checkUploadQuota(req.organizationId!, Number(size) || 0);
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    res.status(status).json({ error: error instanceof Error ? error.message : "Could not verify account plan." });
    return;
  }
  if (!quotaCheck.allowed) { res.status(quotaCheck.status).json(quotaErrorBody(quotaCheck)); return; }
  const originalFilename = String(filename).split(/[\\/]/).pop()!.trim();
  // Any file is stored, so an extensionless upload keeps its bytes under a
  // neutral one instead of being labelled as an image.
  const ext = originalFilename.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  const imageId = crypto.randomUUID();
  const key = buildStorageKey(req.userId!, projectId, imageId, ext);
  const uploadUrl = await generateUploadUrl(key, contentType);
  // Do not create the DB row until the browser confirms that the object upload
  // completed. This prevents interrupted uploads from appearing as broken items.
  res.json({
    uploadUrl,
    imageId,
    key,
    originalName: originalFilename,
    name: name ?? originalFilename,
    mediaKind: mediaKindFor(String(contentType), originalFilename),
  });
});

// ─── Confirm upload ───────────────────────────────────────────────────────────
router.post("/v1/projects/:projectId/images/confirm-upload", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  const projectId = req.params.projectId as string;
  if (!await assertProjectAcceptsUploads(projectId, req.organizationId!, res, req.body ?? {})) return;
  const { imageId, key, width, height, size, tags, album, originalName, name, contentType, takenAt, origin } = req.body ?? {};
  if (!imageId || !key) { res.status(400).json({ error: "imageId and key are required" }); return; }
  if (size != null && Number(size) <= 0) { res.status(400).json({ error: "Empty file — nothing could be read" }); return; }
  const expectedPrefix = `${req.userId}/${projectId}/`;
  if (typeof key !== "string" || !key.startsWith(expectedPrefix)) {
    res.status(400).json({ error: "Invalid storage key" });
    return;
  }
  const capture = captureMetadata(takenAt, origin);
  // What the browser reported, kept with the object so the library can group and
  // preview a video or a recording the same way it does a photo.
  const mimeType = typeof contentType === "string" && contentType.trim() ? contentType.trim().slice(0, 200) : null;
  const mediaKind = mediaKindFor(mimeType, originalName ?? name ?? key);
  const [existing] = await db.select().from(imagesTable)
    .where(and(eq(imagesTable.id, imageId), eq(imagesTable.projectId, projectId))).limit(1);
  // The organization's quota is checked again here, against the confirmed size.
  // A retried confirmation only adds what the existing row does not already hold.
  let quotaCheck: UploadQuotaCheck;
  try {
    quotaCheck = await checkUploadQuota(req.organizationId!, Number(size ?? 0) - Number(existing?.size ?? 0));
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    res.status(status).json({ error: error instanceof Error ? error.message : "Could not verify account plan." });
    return;
  }
  if (!quotaCheck.allowed) {
    // The object is already in storage but never becomes an image; drop it so a
    // rejected upload does not sit there using space.
    if (!existing) deleteObject(key).catch(() => {});
    res.status(quotaCheck.status).json(quotaErrorBody(quotaCheck));
    return;
  }
  if (existing) {
    const updates: Record<string, unknown> = { ...capture };
    if (mimeType) {
      updates.mimeType = mimeType;
      updates.mediaKind = mediaKind;
    }
    if (width != null) updates.width = width;
    if (height != null) updates.height = height;
    if (size != null) updates.size = size;
    if (tags != null) updates.tags = tags;
    if (album != null) updates.album = album;
    Object.assign(updates, await compressionPatch(key, mimeType, mediaKind, size));
    const [updated] = await db.update(imagesTable).set(updates).where(eq(imagesTable.id, imageId)).returning();
    queueTranscode(updated, req.organizationId!, quotaCheck.quota.planKey);
    res.status(200).json(toApiImage(updated));
    return;
  }
  const normalizedOriginalName = String(originalName ?? name ?? "file").split(/[\\/]/).pop()!.trim() || "file";
  const ext = key.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  const updates: Record<string, unknown> = { ...capture };
  if (width != null) updates.width = width;
  if (height != null) updates.height = height;
  if (size != null) updates.size = size;
  if (tags != null) updates.tags = tags;
  if (album != null) updates.album = album;
  Object.assign(updates, await compressionPatch(key, mimeType, mediaKind, size));
  const [img] = await db.insert(imagesTable).values({
    id: imageId,
    projectId,
    name: String(name ?? normalizedOriginalName),
    originalName: normalizedOriginalName,
    storageKey: key,
    format: ext,
    mimeType,
    mediaKind,
    size: Number(size ?? 0),
    tags: Array.isArray(tags) ? tags : [],
    ...updates,
  }).returning();
  queueTranscode(img, req.organizationId!, quotaCheck.quota.planKey);
  res.status(201).json(toApiImage(img));
});

export default router;
