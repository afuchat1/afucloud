import { Hono } from "hono";
import type { Env, AuthVariables } from "../types";
import { createDbClient } from "../lib/db";
import { hasOrganizationPermission, requireAccountAuth, requireAuth } from "../middleware/auth";
import { copyObject, deleteObject, generateUploadUrl } from "../lib/storage";
import { BillingError, getOrganizationEntitlements } from "../lib/billing";
import { publicStorageBase, publicStorageObjectUrl } from "../lib/public-storage-url";

const storageContainers = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

storageContainers.use("*", requireAuth, requireAccountAuth);

/** Storage changes need the organization's cloud.storage permission; reads stay open. */
const manageDenied = { error: "Your organization has not given you permission to change object storage." };

function slugify(value: string): string {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
}

/**
 * Where a container's objects live in the bucket. Containers belong to an
 * organization, but the key keeps the prefix of the account that created the
 * container, so files written before the container moved keep resolving.
 */
function containerPrefix(containerId: string, creatorId: string): string {
  return `containers/${creatorId}/${containerId}/`;
}

/** The path inside the container, whatever account's prefix the key carries. */
function relativeObjectKey(objectKey: string, containerId: string): string {
  const segments = objectKey.split("/");
  if (segments.length > 3 && segments[0] === "containers" && segments[2] === containerId) {
    return segments.slice(3).join("/");
  }
  return objectKey;
}

type CdnResolution = { hostname: string | null; error: string | null };

function normalizeTimestamp(value: unknown, fallback?: unknown): string {
  for (const candidate of [value, fallback]) {
    if (candidate == null || candidate === "") continue;
    const date = candidate instanceof Date ? candidate : new Date(candidate as string | number);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  return new Date().toISOString();
}

function objectApi(object: any, containerId: string, cdn: CdnResolution) {
  const relativeKey = relativeObjectKey(object.object_key, containerId);
  const publicUrl = object.is_folder
    ? null
    : publicStorageObjectUrl(object.object_key, cdn.hostname);

  return {
    id: object.id,
    containerId,
    key: publicUrl,
    storageKey: object.object_key,
    path: relativeKey,
    name: String(object.name ?? relativeKey.split("/").pop() ?? "").split("/").pop() ?? "",
    contentType: object.content_type ?? null,
    size: Number(object.size ?? 0),
    etag: object.etag ?? null,
    isFolder: object.is_folder,
    url: publicUrl,
    createdAt: normalizeTimestamp(object.created_at),
    updatedAt: normalizeTimestamp(object.updated_at, object.created_at),
    cdnError: cdn.error,
  };
}

/**
 * The hostname a container is served on. It is looked up by id alone: the
 * container belongs to the organization, so every member must see the same
 * answer even though the domain itself belongs to one account.
 */
async function resolveCdn(db: ReturnType<typeof createDbClient>, container: any): Promise<CdnResolution> {
  if (!container.cdn_enabled) return { hostname: null, error: null };
  if (!container.cdn_hostname_id) {
    return { hostname: null, error: "CDN is enabled, but no hostname is selected." };
  }
  const hostname = await db.getCdnHostnameById(container.cdn_hostname_id);
  if (!hostname) {
    return { hostname: null, error: "The selected hostname is missing or is not configured for CDN service." };
  }
  const domain = await db.getDomainById(hostname.domain_id);
  if (domain?.verification_status !== "verified") {
    return { hostname: null, error: "The selected hostname's root domain is not verified." };
  }
  if (hostname.status !== "active" || hostname.ssl_status !== "active" || hostname.dns_status !== "configured") {
    return { hostname: null, error: "The selected hostname is not ready: hostname, SSL, and DNS must all be active/configured." };
  }
  return { hostname: String(hostname.hostname).replace(/\.$/, ""), error: null };
}

function containerApi(container: any, containerStats: { objectCount: number; storageUsed: number }, cdn: CdnResolution) {
  return {
    id: container.id,
    projectId: container.project_id ?? null,
    name: container.name,
    slug: container.slug,
    description: container.description ?? null,
    accessMode: container.access_mode ?? "private",
    cdnEnabled: Boolean(container.cdn_enabled),
    cdnHostnameId: container.cdn_hostname_id ?? null,
    cdnStatus: container.cdn_status ?? (container.cdn_enabled ? "pending" : "disabled"),
    createdAt: normalizeTimestamp(container.created_at),
    updatedAt: normalizeTimestamp(container.updated_at, container.created_at),
    ...containerStats,
    cdnUrl: cdn.hostname ? publicStorageBase(cdn.hostname) : null,
    cdnError: cdn.error,
  };
}

function validRelativePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim().replace(/^\/+|\/+$/g, "");
  const segments = path.split("/");
  if (!path || segments.some(segment => !segment || segment === "." || segment === ".." || segment.includes("\\"))) return null;
  return path;
}

async function ensureFolder(
  db: ReturnType<typeof createDbClient>,
  container: any,
  creatorId: string,
  relativePath: string,
) {
  const objectKey = `${containerPrefix(container.id, container.user_id)}${relativePath}`;
  const existing = await db.getStorageObjectByKey(objectKey, container.id);
  if (existing) {
    if (!existing.is_folder) throw new Error(`A file already exists at folder path "${relativePath}".`);
    return existing;
  }
  try {
    return await db.createStorageObject({
      container_id: container.id,
      user_id: creatorId,
      object_key: objectKey,
      name: relativePath.split("/").pop(),
      is_folder: true,
    });
  } catch (error) {
    const raced = await db.getStorageObjectByKey(objectKey, container.id);
    if (raced?.is_folder) return raced;
    throw error;
  }
}

async function ensureParentFolders(
  db: ReturnType<typeof createDbClient>,
  container: any,
  creatorId: string,
  relativePath: string,
) {
  const segments = relativePath.split("/");
  for (let length = 1; length < segments.length; length++) {
    await ensureFolder(db, container, creatorId, segments.slice(0, length).join("/"));
  }
}

async function stats(db: ReturnType<typeof createDbClient>, container: any) {
  const objects = await db.getStorageObjects(container.id);
  const files = objects.filter(object => !object.is_folder);
  return {
    objectCount: files.length,
    storageUsed: files.reduce((total, object) => total + Number(object.size ?? 0), 0),
  };
}

storageContainers.get("/", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const containers = await db.getStorageContainers(c.get("organizationId")!);
  return c.json(await Promise.all(containers.map(async container => {
    const containerStats = await stats(db, container);
    return containerApi(container, containerStats, await resolveCdn(db, container));
  })));
});

storageContainers.post("/", requireAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.storage")) return c.json(manageDenied, 403);
  const body = await c.req.json().catch(() => ({}));
  const name = String(body.name ?? "").trim();
  if (name.length < 2) return c.json({ error: "Container name is required" }, 400);
  const slug = slugify(name);
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  const containers = await db.getStorageContainers(organizationId);
  const existing = containers.find(container => container.slug === slug);
  if (existing) return c.json({ error: "A container with that name already exists" }, 409);
  let entitlements;
  try {
    entitlements = await getOrganizationEntitlements(db, c.env, organizationId);
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    return c.json({ error: error instanceof Error ? error.message : "Could not verify account plan." }, status as 400);
  }
  if (containers.length >= entitlements.tier.limits.storageContainers) {
    return c.json({
      error: `Your ${entitlements.tier.name} plan allows up to ${entitlements.tier.limits.storageContainers} storage containers.`,
      upgradeRequired: true,
      limit: entitlements.tier.limits.storageContainers,
      tier: entitlements.tierKey,
    }, 402);
  }
  const created = await db.createStorageContainer({
    organization_id: organizationId,
    user_id: c.get("userId"),
    name,
    slug,
    description: body.description || null,
    project_id: body.projectId || null,
  });
  return c.json(containerApi(created, { objectCount: 0, storageUsed: 0 }, { hostname: null, error: null }), 201);
});

storageContainers.get("/:id", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const container = await db.getStorageContainer(c.req.param("id"), c.get("organizationId")!);
  if (!container) return c.json({ error: "Container not found" }, 404);
  return c.json(containerApi(container, await stats(db, container), await resolveCdn(db, container)));
});

storageContainers.patch("/:id", requireAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.storage")) return c.json(manageDenied, 403);
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  const container = await db.getStorageContainer(c.req.param("id"), organizationId);
  if (!container) return c.json({ error: "Container not found" }, 404);
  const body = await c.req.json().catch(() => ({}));
  const updates: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) return c.json({ error: "Name cannot be empty" }, 400);
    updates.name = name;
    updates.slug = slugify(name);
  }
  if (body.description !== undefined) updates.description = body.description || null;
  if (body.accessMode !== undefined && ["private", "public"].includes(body.accessMode)) updates.access_mode = body.accessMode;
  const updated = await db.updateStorageContainer(container.id, organizationId, updates);
  return c.json(containerApi(updated, await stats(db, updated), await resolveCdn(db, updated)));
});

storageContainers.delete("/:id", requireAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.storage")) return c.json(manageDenied, 403);
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  const container = await db.getStorageContainer(c.req.param("id"), organizationId);
  if (!container) return c.json({ error: "Container not found" }, 404);
  const objects = await db.getStorageObjects(container.id);
  await Promise.allSettled(objects.filter(object => !object.is_folder).map(object => deleteObject(object.object_key, c.env)));
  await db.deleteStorageContainer(container.id, organizationId);
  return c.json({ message: "Container deleted" });
});

storageContainers.get("/:id/objects", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const container = await db.getStorageContainer(c.req.param("id"), c.get("organizationId")!);
  if (!container) return c.json({ error: "Container not found" }, 404);
  const prefix = (c.req.query("prefix") ?? "").replace(/^\/+|\/+$/g, "");
  const storagePrefix = prefix
    ? `${containerPrefix(container.id, container.user_id)}${prefix}`
    : containerPrefix(container.id, container.user_id);
  const objects = (await db.getStorageObjects(container.id, storagePrefix)).filter(object => {
    const relative = relativeObjectKey(object.object_key, container.id);
    const current = prefix ? relative.slice(prefix.length + 1) : relative;
    return current.length > 0 && !current.includes("/");
  });
  const cdn = await resolveCdn(db, container);
  return c.json({ prefix, cdnError: cdn.error, objects: objects.map(object => objectApi(object, container.id, cdn)) });
});

storageContainers.post("/:id/folders", requireAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.storage")) return c.json(manageDenied, 403);
  const db = createDbClient(c.env);
  const container = await db.getStorageContainer(c.req.param("id"), c.get("organizationId")!);
  if (!container) return c.json({ error: "Container not found" }, 404);
  const name = validRelativePath((await c.req.json().catch(() => ({}))).name);
  if (!name) return c.json({ error: "Enter a valid folder path" }, 400);
  try {
    const segments = name.split("/");
    let folder: any = null;
    for (let length = 1; length <= segments.length; length++) {
      folder = await ensureFolder(db, container, c.get("userId"), segments.slice(0, length).join("/"));
    }
    const cdn = await resolveCdn(db, container);
    return c.json(objectApi(folder, container.id, cdn), 201);
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Unable to create folder" }, 409);
  }
});

storageContainers.post("/:id/upload-url", requireAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.storage")) return c.json(manageDenied, 403);
  const db = createDbClient(c.env);
  const container = await db.getStorageContainer(c.req.param("id"), c.get("organizationId")!);
  if (!container) return c.json({ error: "Container not found" }, 404);
  const body = await c.req.json().catch(() => ({}));
  const name = validRelativePath(body.name);
  const contentType = String(body.contentType ?? "application/octet-stream");
  if (!name) return c.json({ error: "Enter a valid object path" }, 400);
  if (body.size !== undefined && (!Number.isFinite(Number(body.size)) || Number(body.size) < 0)) {
    return c.json({ error: "size must be a non-negative number" }, 400);
  }
  let entitlements;
  try {
    entitlements = await getOrganizationEntitlements(db, c.env, c.get("organizationId")!);
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    return c.json({ error: error instanceof Error ? error.message : "Could not verify account plan." }, status as 400);
  }
  if (body.size !== undefined && Number(body.size) > entitlements.tier.limits.maxFileSizeBytes) {
    return c.json({
      error: `Your ${entitlements.tier.name} plan allows uploads up to ${Math.round(entitlements.tier.limits.maxFileSizeBytes / 1024 / 1024)} MB.`,
      upgradeRequired: true,
      limitBytes: entitlements.tier.limits.maxFileSizeBytes,
      tier: entitlements.tierKey,
    }, 413);
  }
  const key = `${containerPrefix(container.id, container.user_id)}${name}`;
  const uploadUrl = await generateUploadUrl(key, contentType, c.env);
  return c.json({ uploadUrl, objectId: crypto.randomUUID(), key, name });
});

storageContainers.post("/:id/objects/confirm", requireAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.storage")) return c.json(manageDenied, 403);
  const db = createDbClient(c.env);
  const container = await db.getStorageContainer(c.req.param("id"), c.get("organizationId")!);
  if (!container) return c.json({ error: "Container not found" }, 404);
  const body = await c.req.json().catch(() => ({}));
  const name = validRelativePath(body.name);
  const key = String(body.key ?? "");
  const prefix = containerPrefix(container.id, container.user_id);
  if (!name || key !== `${prefix}${name}`) return c.json({ error: "Invalid object confirmation" }, 400);
  const userId = c.get("userId");
  try {
    await ensureParentFolders(db, container, userId, name);
    const existing = await db.getStorageObjectByKey(key, container.id);
    if (existing?.is_folder) return c.json({ error: "A folder already exists at this object path" }, 409);
    let entitlements;
    try {
      entitlements = await getOrganizationEntitlements(db, c.env, c.get("organizationId")!);
    } catch (error) {
      const status = error instanceof BillingError ? error.status : 502;
      return c.json({ error: error instanceof Error ? error.message : "Could not verify account plan." }, status as 400);
    }
    const uploadedObject = await c.env.IMAGES_BUCKET.head(key);
    if (!uploadedObject) return c.json({ error: "Uploaded object could not be found in storage" }, 409);
    if (uploadedObject.size > entitlements.tier.limits.maxFileSizeBytes) {
      await deleteObject(key, c.env);
      if (existing) await db.deleteStorageObject(existing.id, container.id);
      return c.json({
        error: `Your ${entitlements.tier.name} plan allows uploads up to ${Math.round(entitlements.tier.limits.maxFileSizeBytes / 1024 / 1024)} MB.`,
        upgradeRequired: true,
        limitBytes: entitlements.tier.limits.maxFileSizeBytes,
        tier: entitlements.tierKey,
      }, 413);
    }
    const object = existing
      ? await db.updateStorageObject(existing.id, container.id, {
          name: name.split("/").pop(),
          content_type: body.contentType || null,
          size: uploadedObject.size,
          etag: body.etag || null,
          updated_at: new Date().toISOString(),
        })
      : await db.createStorageObject({
          container_id: container.id,
          user_id: userId,
          object_key: key,
          name: name.split("/").pop(),
          content_type: body.contentType || null,
          size: uploadedObject.size,
          etag: body.etag || null,
        });
    return c.json(objectApi(object, container.id, await resolveCdn(db, container)), existing ? 200 : 201);
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Unable to confirm uploaded object" }, 409);
  }
});

storageContainers.get("/:containerId/objects/:objectId", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const container = await db.getStorageContainer(c.req.param("containerId"), c.get("organizationId")!);
  if (!container) return c.json({ error: "Container not found" }, 404);
  const object = await db.getStorageObject(c.req.param("objectId"), container.id);
  if (!object) return c.json({ error: "Object not found" }, 404);
  return c.json(objectApi(object, container.id, await resolveCdn(db, container)));
});

storageContainers.patch("/:containerId/objects/:objectId", requireAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.storage")) return c.json(manageDenied, 403);
  const db = createDbClient(c.env);
  const container = await db.getStorageContainer(c.req.param("containerId"), c.get("organizationId")!);
  if (!container) return c.json({ error: "Container not found" }, 404);
  const object = await db.getStorageObject(c.req.param("objectId"), container.id);
  if (!object) return c.json({ error: "Object not found" }, 404);
  const body = await c.req.json().catch(() => ({}));
  const name = String(body.name ?? object.name).trim().replace(/^\/+/, "");
  if (!name || name.includes("..")) return c.json({ error: "Invalid object name" }, 400);
  const prefix = object.object_key.includes("/") ? object.object_key.slice(0, object.object_key.lastIndexOf("/") + 1) : "";
  const nextKey = object.is_folder
    ? `${containerPrefix(container.id, container.user_id)}${name}`
    : `${prefix}${name}`;
  if (!object.is_folder && nextKey !== object.object_key) {
    await copyObject(object.object_key, nextKey, c.env);
    await deleteObject(object.object_key, c.env);
  }
  const updated = await db.updateStorageObject(object.id, container.id, {
    name,
    object_key: nextKey,
    updated_at: new Date().toISOString(),
  });
  return c.json(objectApi(updated, container.id, await resolveCdn(db, container)));
});

storageContainers.delete("/:containerId/objects/:objectId", requireAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.storage")) return c.json(manageDenied, 403);
  const db = createDbClient(c.env);
  const container = await db.getStorageContainer(c.req.param("containerId"), c.get("organizationId")!);
  if (!container) return c.json({ error: "Container not found" }, 404);
  const object = await db.getStorageObject(c.req.param("objectId"), container.id);
  if (!object) return c.json({ error: "Object not found" }, 404);
  if (!object.is_folder) await deleteObject(object.object_key, c.env).catch(() => {});
  await db.deleteStorageObject(object.id, container.id);
  return c.json({ message: "Object deleted" });
});

storageContainers.patch("/:id/cdn", requireAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.storage")) return c.json(manageDenied, 403);
  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  const container = await db.getStorageContainer(c.req.param("id"), organizationId);
  if (!container) return c.json({ error: "Container not found" }, 404);
  const body = await c.req.json().catch(() => ({}));
  if (!body.enabled) {
    const updated = await db.updateStorageContainer(container.id, organizationId, {
      cdn_enabled: false,
      cdn_hostname_id: null,
      cdn_status: "disabled",
    });
    return c.json(containerApi(updated, await stats(db, updated), { hostname: null, error: null }));
  }
  const hostnameId = String(body.hostnameId ?? "");
  const hostnames = await db.getHostnamesForCdn(c.get("userId"), hostnameId);
  const hostname = hostnames.find(item => item.service === "cdn" && item.status === "active");
  const domain = hostname ? await db.getDomain(hostname.domain_id, c.get("userId")) : null;
  if (!hostname || !domain || domain.verification_status !== "verified") {
    return c.json({ error: "Select a CDN hostname on one of your verified domains." }, 400);
  }
  if (hostname.ssl_status !== "active" || hostname.dns_status !== "configured") {
    return c.json({ error: "The selected hostname is not ready: verify its DNS and SSL status first." }, 400);
  }
  const updated = await db.updateStorageContainer(container.id, organizationId, {
    cdn_enabled: true,
    cdn_hostname_id: hostname.id,
    cdn_status: "active",
  });
  return c.json(containerApi(updated, await stats(db, updated), { hostname: hostname.hostname, error: null }));
});

export default storageContainers;
