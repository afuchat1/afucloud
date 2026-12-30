import { Hono } from "hono";
import type { Env, AuthVariables } from "../types";
import { createDbClient } from "../lib/db";
import { requireAuth, requireOrganization, requireProjectAuth } from "../middleware/auth";
import { generateUploadUrl, buildStorageKey, getPublicUrl, deleteObject, putObject } from "../lib/storage";
import { compressImage } from "@workspace/hosting-core/compress";
import { planIncludesTranscode } from "@workspace/hosting-core/transcode";
import { dispatchTranscode } from "../lib/transcode-dispatch";
import { dispatchWebhook } from "./webhooks";
import { BillingError, getOrganizationEntitlements } from "../lib/billing";
import { formatStorageSize } from "../lib/ecosystem-plans";
import { mediaKindFor } from "@workspace/hosting-core";

const images = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

images.use("*", requireAuth, requireProjectAuth, requireOrganization);

function toApiImage(img: any, env: Env) {
  return {
    id: img.id,
    projectId: img.project_id,
    name: img.name,
    originalName: img.original_name,
    url: getPublicUrl(img.storage_key, img.media_kind),
    publicUrl: getPublicUrl(img.storage_key, img.media_kind),
    format: img.format,
    mimeType: img.mime_type ?? null,
    mediaKind: img.media_kind ?? "image",
    size: img.size,
    // The measured effect of the compression pass: what arrived, what is stored
    // now, and how much that saved. Rows written before compression existed
    // report their size as the original, so nothing looks compressed by mistake.
    originalSize: img.original_size ?? img.size,
    savedBytes: Math.max(0, (img.original_size ?? img.size) - img.size),
    savedPercent: img.original_size && img.original_size > img.size
      ? Math.round(((img.original_size - img.size) / img.original_size) * 100)
      : 0,
    compression: img.compression ?? null,
    width: img.width,
    height: img.height,
    favorite: img.favorite,
    tags: img.tags ?? [],
    album: img.album,
    takenAt: img.taken_at ?? null,
    origin: img.origin ?? null,
    deletedAt: img.deleted_at ?? null,
    createdAt: img.created_at,
    updatedAt: img.updated_at ?? null,
  };
}

async function assertProjectOwner(
  db: ReturnType<typeof createDbClient>,
  projectId: string,
  organizationId: string,
): Promise<boolean> {
  const project = await db.getProject(projectId, organizationId);
  return !!project;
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

/**
 * The plan's storage allowance is shared by every project on the account, so a
 * full account stops uploads everywhere. Returns null when the upload fits.
 */
async function storageQuotaError(
  db: ReturnType<typeof createDbClient>,
  organizationId: string,
  entitlements: Awaited<ReturnType<typeof getOrganizationEntitlements>>,
  incomingBytes: number,
) {
  const limitBytes = entitlements.tier.limits.storageBytes;
  const usedBytes = await db.getAccountStorageUsed(organizationId);
  const size = Number.isFinite(incomingBytes) ? Math.max(0, incomingBytes) : 0;
  if (usedBytes + size <= limitBytes) return null;
  return {
    error: `Your ${entitlements.tier.name} plan includes ${formatStorageSize(limitBytes)} of storage across all projects, and ${formatStorageSize(usedBytes)} is already used. Delete files or upgrade your plan to upload more.`,
    upgradeRequired: true,
    tier: entitlements.tierKey,
    limitBytes,
    usedBytes,
  };
}

// GET /v1/projects/:projectId/images
images.get("/", requireAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const db = createDbClient(c.env);
  if (!await assertProjectOwner(db, projectId, c.get("organizationId")!)) return c.json({ error: "Project not found" }, 404);
  const query = Object.fromEntries(new URL(c.req.url).searchParams);
  const result = await db.getImages(projectId, query);
  return c.json({ images: result.images.map(img => toApiImage(img, c.env)), total: result.total, page: parseInt(query.page ?? "1"), limit: parseInt(query.limit ?? "50") });
});

// GET /v1/projects/:projectId/images/trash
images.get("/trash", requireAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const db = createDbClient(c.env);
  if (!await assertProjectOwner(db, projectId, c.get("organizationId")!)) return c.json({ error: "Project not found" }, 404);
  const deleted = await db.getDeletedImages(projectId);
  return c.json({ images: deleted.map(img => toApiImage(img, c.env)), total: deleted.length });
});

// DELETE /v1/projects/:projectId/images/trash (empty trash)
images.delete("/trash", requireAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const db = createDbClient(c.env);
  if (!await assertProjectOwner(db, projectId, c.get("organizationId")!)) return c.json({ error: "Project not found" }, 404);
  const deleted = await db.emptyTrash(projectId);
  Promise.allSettled(deleted.map((img: any) => deleteObject(img.storage_key, c.env)));
  if (deleted.length > 0) {
    await db.logActivity({
      user_id: c.get("userId"),
      project_id: projectId,
      action: "delete",
      resource: "images",
      metadata: { count: deleted.length, permanent: true },
    });
  }
  return c.json({ message: `${deleted.length} images permanently deleted`, count: deleted.length });
});

// POST /v1/projects/:projectId/images/upload-url
images.post("/upload-url", requireAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const db = createDbClient(c.env);
  const project = await db.getProject(projectId, c.get("organizationId")!);
  if (!project) return c.json({ error: "Project not found" }, 404);
  if (project.paused_at) return c.json(PAUSED_UPLOAD, 409);
  const { filename, contentType, name, size } = await c.req.json().catch(() => ({}));
  if (!filename || !contentType) return c.json({ error: "filename and contentType are required" }, 400);
  if (size !== undefined && (!Number.isFinite(Number(size)) || Number(size) < 0)) {
    return c.json({ error: "size must be a non-negative number" }, 400);
  }
  let entitlements;
  try {
    entitlements = await getOrganizationEntitlements(db, c.env, c.get("organizationId")!);
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    return c.json({ error: error instanceof Error ? error.message : "Could not verify account plan." }, status as 400);
  }
  if (size !== undefined && Number(size) > entitlements.tier.limits.maxFileSizeBytes) {
    return c.json({
      error: `Your ${entitlements.tier.name} plan allows uploads up to ${Math.round(entitlements.tier.limits.maxFileSizeBytes / 1024 / 1024)} MB.`,
      upgradeRequired: true,
      limitBytes: entitlements.tier.limits.maxFileSizeBytes,
      tier: entitlements.tierKey,
    }, 413);
  }
  const quotaError = await storageQuotaError(db, c.get("organizationId")!, entitlements, Number(size) || 0);
  if (quotaError) return c.json(quotaError, 403);
  // Any file is stored, so an extensionless upload keeps its bytes under a
  // neutral one instead of being labelled as an image.
  const ext = filename.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  const mediaKind = mediaKindFor(String(contentType), filename);
  const imageId = crypto.randomUUID();
  const key = buildStorageKey(c.get("userId"), projectId, imageId, ext);
  const uploadUrl = await generateUploadUrl(key, contentType, c.env);
  await db.createImage({
    id: imageId,
    project_id: projectId,
    name: name ?? filename,
    original_name: filename,
    storage_key: key,
    format: ext,
    mime_type: String(contentType).slice(0, 200),
    media_kind: mediaKind,
    size: 0,
    tags: [],
  });
  return c.json({ uploadUrl, imageId, key, mediaKind });
});

// POST /v1/projects/:projectId/images/confirm-upload
images.post("/confirm-upload", requireAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const db = createDbClient(c.env);
  const project = await db.getProject(projectId, c.get("organizationId")!);
  if (!project) return c.json({ error: "Project not found" }, 404);
  const { imageId, key, width, height, tags, album, takenAt, origin, contentType } = await c.req.json().catch(() => ({}));
  if (project.paused_at) {
    // The browser may already have PUT the bytes after /upload-url created a
    // size-zero row, so the refusal drops that pending upload instead of
    // leaving orphaned storage and a stale gallery entry behind.
    if (imageId && key) {
      const pending = await db.getImage(imageId, projectId);
      if (pending && pending.storage_key === key) {
        await deleteObject(pending.storage_key, c.env);
        await db.hardDeleteImage(pending.id);
      }
    }
    return c.json(PAUSED_UPLOAD, 409);
  }
  if (!imageId || !key) return c.json({ error: "imageId and key are required" }, 400);
  const image = await db.getImage(imageId, projectId);
  if (!image || image.storage_key !== key) return c.json({ error: "Image upload was not found" }, 404);
  let entitlements;
  try {
    entitlements = await getOrganizationEntitlements(db, c.env, c.get("organizationId")!);
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    return c.json({ error: error instanceof Error ? error.message : "Could not verify account plan." }, status as 400);
  }
  const uploadedObject = await c.env.IMAGES_BUCKET.head(image.storage_key);
  if (!uploadedObject) return c.json({ error: "Uploaded image could not be found in storage" }, 409);
  if (uploadedObject.size > entitlements.tier.limits.maxFileSizeBytes) {
    await deleteObject(image.storage_key, c.env);
    await db.hardDeleteImage(image.id);
    return c.json({
      error: `Your ${entitlements.tier.name} plan allows uploads up to ${Math.round(entitlements.tier.limits.maxFileSizeBytes / 1024 / 1024)} MB.`,
      upgradeRequired: true,
      limitBytes: entitlements.tier.limits.maxFileSizeBytes,
      tier: entitlements.tierKey,
    }, 413);
  }
  const quotaError = await storageQuotaError(db, c.get("userId"), entitlements, uploadedObject.size - (image.size ?? 0));
  if (quotaError) {
    await deleteObject(image.storage_key, c.env);
    await db.hardDeleteImage(image.id);
    return c.json(quotaError, 403);
  }
  const updates: Record<string, unknown> = {};
  // What the browser reported, kept with the object so the library can group and
  // preview a video or a recording the same way it does a photo.
  const reportedType = typeof contentType === "string" && contentType.trim() ? contentType.trim().slice(0, 200) : null;
  if (reportedType) {
    updates.mime_type = reportedType;
    updates.media_kind = mediaKindFor(reportedType, image.original_name ?? image.name);
  }
  if (width != null) updates.width = width;
  if (height != null) updates.height = height;
  // AfuCloud compresses what it stores: the upload is re-encoded at the same
  // pixel dimensions and only the smaller bytes are kept. It runs here — after
  // the bytes are in the bucket, before the row is confirmed — so an upload from
  // the dashboard and one sent straight to the API get identical treatment.
  const effectiveType = String(updates.mime_type ?? image.mime_type ?? "");
  let storedSize = uploadedObject.size;
  let compression: string | null = null;
  if (mediaKindFor(effectiveType, image.original_name ?? image.name) === "image") {
    try {
      const object = await c.env.IMAGES_BUCKET.get(image.storage_key);
      if (object) {
        const original = new Uint8Array(await object.arrayBuffer());
        const compressed = await compressImage(original, effectiveType);
        if (compressed) {
          const compressedKey = `${image.storage_key.replace(/\.[a-z0-9]+$/i, "")}.${compressed.format}`;
          await putObject(compressedKey, compressed.bytes, compressed.mimeType, c.env);
          if (compressedKey !== image.storage_key) await deleteObject(image.storage_key, c.env);
          updates.storage_key = compressedKey;
          updates.format = compressed.format;
          updates.mime_type = compressed.mimeType;
          updates.width = compressed.width;
          updates.height = compressed.height;
          storedSize = compressed.bytes.byteLength;
          compression = compressed.format;
        }
      }
    } catch (error) {
      // Compression never blocks an upload: the original bytes simply stay.
      console.error("[AfuCloud Images] compression skipped", error instanceof Error ? error.message : "unknown error");
    }
  }
  // What arrived and what is stored are both recorded, so the saving the API and
  // the dashboard report is measured rather than estimated.
  updates.original_size = uploadedObject.size;
  updates.compression = compression;
  updates.size = storedSize;
  if (tags != null) updates.tags = tags;
  if (album != null) updates.album = album;
  const parsedTakenAt = takenAt ? new Date(String(takenAt)) : null;
  if (parsedTakenAt && Number.isFinite(parsedTakenAt.getTime())) updates.taken_at = parsedTakenAt.toISOString();
  if (typeof origin === "string" && origin.trim()) updates.origin = origin.replace(/\s+/g, " ").trim().slice(0, 120);
  const img = await db.updateImage(imageId, updates);
  if (!img) return c.json({ error: "Image not found" }, 404);
  await db.logActivity({ user_id: c.get("userId"), project_id: projectId, action: "upload", resource: "image", resource_id: imageId });
  c.executionCtx.waitUntil(dispatchWebhook(projectId, "image.uploaded", toApiImage(img, c.env), c.env));
  // A video or a recording is too heavy for the Worker, so it is handed to the
  // transcoder on AfuCloud's server; the callback records the smaller copy.
  // That server is what a paid plan buys: on Free the file stays as uploaded.
  if (!planIncludesTranscode(entitlements.tierKey)) return c.json(toApiImage(img, c.env), 201);
  const transcode = dispatchTranscode(c.env, {
    imageId: img.id,
    projectId,
    organizationId: c.get("organizationId")!,
    storageKey: img.storage_key,
    mimeType: img.mime_type,
    mediaKind: img.media_kind,
    size: img.size,
  }).catch((error) => {
    // Transcoding never blocks or fails an upload: the file stays as sent.
    console.error("[AfuCloud Images] transcode dispatch failed", error instanceof Error ? error.message : "unknown error");
    return false;
  });
  try {
    c.executionCtx.waitUntil(transcode);
  } catch {
    // Outside a Worker request (tests) there is no context to attach to.
  }
  return c.json(toApiImage(img, c.env), 201);
});

// GET /v1/projects/:projectId/images/:id
images.get("/:id", requireAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const id = c.req.param("id")!;
  const db = createDbClient(c.env);
  if (!await assertProjectOwner(db, projectId, c.get("organizationId")!)) return c.json({ error: "Project not found" }, 404);
  const img = await db.getImage(id, projectId);
  if (!img) return c.json({ error: "Image not found" }, 404);
  return c.json(toApiImage(img, c.env));
});

// PATCH /v1/projects/:projectId/images/:id
images.patch("/:id", requireAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const id = c.req.param("id")!;
  const db = createDbClient(c.env);
  if (!await assertProjectOwner(db, projectId, c.get("organizationId")!)) return c.json({ error: "Project not found" }, 404);
  const { name, tags, album } = await c.req.json().catch(() => ({}));
  const updates: Record<string, unknown> = {};
  if (name != null) updates.name = name;
  if (tags != null) updates.tags = tags;
  if (album !== undefined) updates.album = album;
  const img = await db.updateImage(id, updates);
  if (!img) return c.json({ error: "Image not found" }, 404);
  await db.logActivity({ user_id: c.get("userId"), project_id: projectId, action: "update", resource: "image", resource_id: id });
  c.executionCtx.waitUntil(dispatchWebhook(projectId, "image.updated", toApiImage(img, c.env), c.env));
  return c.json(toApiImage(img, c.env));
});

// DELETE /v1/projects/:projectId/images/:id (soft delete)
images.delete("/:id", requireAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const id = c.req.param("id")!;
  const db = createDbClient(c.env);
  if (!await assertProjectOwner(db, projectId, c.get("organizationId")!)) return c.json({ error: "Project not found" }, 404);
  const img = await db.softDeleteImage(id);
  if (!img) return c.json({ error: "Image not found" }, 404);
  await db.logActivity({ user_id: c.get("userId"), project_id: projectId, action: "delete", resource: "image", resource_id: id });
  c.executionCtx.waitUntil(dispatchWebhook(projectId, "image.deleted", { ...toApiImage(img, c.env), deleted: true }, c.env));
  return c.json({ message: "Image moved to trash" });
});

// PATCH /v1/projects/:projectId/images/:id/favorite
images.patch("/:id/favorite", requireAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const id = c.req.param("id")!;
  const db = createDbClient(c.env);
  if (!await assertProjectOwner(db, projectId, c.get("organizationId")!)) return c.json({ error: "Project not found" }, 404);
  const current = await db.getImage(id, projectId);
  if (!current) return c.json({ error: "Image not found" }, 404);
  const img = await db.updateImage(id, { favorite: !current.favorite });
  await db.logActivity({
    user_id: c.get("userId"),
    project_id: projectId,
    action: "update",
    resource: "image",
    resource_id: id,
    metadata: { favorite: img.favorite },
  });
  c.executionCtx.waitUntil(dispatchWebhook(projectId, "image.updated", toApiImage(img, c.env), c.env));
  return c.json(toApiImage(img, c.env));
});

// POST /v1/projects/:projectId/images/:id/restore
images.post("/:id/restore", requireAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const id = c.req.param("id")!;
  const db = createDbClient(c.env);
  if (!await assertProjectOwner(db, projectId, c.get("organizationId")!)) return c.json({ error: "Project not found" }, 404);
  const img = await db.restoreImage(id);
  if (!img) return c.json({ error: "Image not found" }, 404);
  await db.logActivity({ user_id: c.get("userId"), project_id: projectId, action: "restore", resource: "image", resource_id: id });
  c.executionCtx.waitUntil(dispatchWebhook(projectId, "image.updated", toApiImage(img, c.env), c.env));
  return c.json(toApiImage(img, c.env));
});

// DELETE /v1/projects/:projectId/images/:id/permanent
images.delete("/:id/permanent", requireAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const id = c.req.param("id")!;
  const db = createDbClient(c.env);
  if (!await assertProjectOwner(db, projectId, c.get("organizationId")!)) return c.json({ error: "Project not found" }, 404);
  const img = await db.hardDeleteImage(id);
  if (!img) return c.json({ error: "Image not found" }, 404);
  await db.logActivity({
    user_id: c.get("userId"),
    project_id: projectId,
    action: "delete",
    resource: "image",
    resource_id: id,
    metadata: { permanent: true },
  });
  deleteObject(img.storage_key, c.env).catch(() => {});
  c.executionCtx.waitUntil(dispatchWebhook(projectId, "image.deleted", { imageId: id, projectId, deleted: true }, c.env));
  return c.json({ message: "Image permanently deleted" });
});

export default images;
