import { Hono } from "hono";
import type { Env, AuthVariables } from "../types";
import { createDbClient } from "../lib/db";
import {
  hasOrganizationPermission,
  requireAccountAuth,
  requireAuth,
  requireOrganization,
  requireProjectAuth,
} from "../middleware/auth";
import { dispatchWebhook } from "./webhooks";
import { BillingError } from "../lib/billing";
import { enforceProjectPauses, projectAccess } from "../lib/project-access";
import { setProjectPauseMarker } from "../lib/project-pause-marker";
import { activeProjects, resumeBlocker } from "@workspace/hosting-core";

const projects = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

projects.use("/:id", requireAuth, requireProjectAuth);

/** Image projects are changed only with the organization's cloud.projects permission. */
const manageDenied = { error: "Your organization has not given you permission to change image projects." };

function slugify(name: string): string {
  return name.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 60)
    + "-" + Math.random().toString(36).slice(2, 6);
}

// PostgREST returns snake_case rows; the published API contract is camelCase,
// so every project response goes through this mapper (dates included).
function toProject(project: any) {
  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    description: project.description ?? null,
    organizationId: project.organization_id,
    userId: project.user_id,
    createdAt: project.created_at,
    updatedAt: project.updated_at ?? null,
    pausedAt: project.paused_at ?? null,
    pauseReason: project.pause_reason ?? null,
  };
}

async function withStats(db: ReturnType<typeof createDbClient>, project: any) {
  const stats = await db.getImageStats(project.id);
  return { ...toProject(project), imageCount: stats.totalImages, storageUsed: stats.storageUsed };
}

// GET /v1/projects
projects.get("/", requireAuth, requireOrganization, async (c) => {
  const db = createDbClient(c.env);
  // Opening the dashboard applies the plan, so a lapsed subscription or a
  // smaller plan pauses what it no longer covers before the list is shown.
  const list = c.get("authKind") === "project_key"
    ? [await db.getProject(c.get("projectId")!, c.get("organizationId")!)].filter(Boolean)
    : (await enforceProjectPauses(db, c.env, c.get("organizationId")!)).projects;
  const withStatsList = await Promise.all(list.map(p => withStats(db, p)));
  return c.json(withStatsList);
});

// POST /v1/projects
projects.post("/", requireAuth, requireAccountAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.projects")) return c.json(manageDenied, 403);
  const { name, description } = await c.req.json().catch(() => ({}));
  if (!name) return c.json({ error: "name is required" }, 400);
  const db = createDbClient(c.env);
  let access;
  try {
    access = await projectAccess(db, c.env, c.get("organizationId")!);
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    return c.json({ error: error instanceof Error ? error.message : "Could not verify account plan." }, status as 400);
  }
  const activeCount = activeProjects(access.projects).length;
  if (activeCount >= access.gate.limit) {
    return c.json({
      error: `Your ${access.gate.planName} plan keeps ${access.gate.limit} projects active. Pause one or upgrade to add another.`,
      upgradeRequired: true,
      limit: access.gate.limit,
    }, 402);
  }
  const project = await db.createProject({
    name,
    slug: slugify(name),
    description,
    user_id: c.get("userId"),
    organization_id: c.get("organizationId")!,
  });
  await db.logActivity({ user_id: c.get("userId"), project_id: project.id, action: "create", resource: "project", resource_id: project.id });
  c.executionCtx.waitUntil(dispatchWebhook(project.id, "project.created", project, c.env));
  return c.json({ ...toProject(project), imageCount: 0, storageUsed: 0 }, 201);
});

// GET /v1/projects/:id
projects.get("/:id", requireAuth, requireOrganization, async (c) => {
  const db = createDbClient(c.env);
  const project = await db.getProject(c.req.param("id"), c.get("organizationId")!);
  if (!project) return c.json({ error: "Project not found" }, 404);
  return c.json(await withStats(db, project));
});

// PATCH /v1/projects/:id
projects.patch("/:id", requireAuth, requireAccountAuth, async (c) => {
  const db = createDbClient(c.env);
  const existing = await db.getProject(c.req.param("id"), c.get("organizationId")!);
  if (!existing) return c.json({ error: "Project not found" }, 404);
  if (!hasOrganizationPermission(c, "cloud.projects")) return c.json(manageDenied, 403);
  const { name, description } = await c.req.json().catch(() => ({}));
  const updates: Record<string, unknown> = {};
  if (name != null) updates.name = name;
  if (description !== undefined) updates.description = description;
  const updated = await db.updateProject(c.req.param("id"), updates);
  return c.json(await withStats(db, updated));
});

// DELETE /v1/projects/:id
projects.delete("/:id", requireAuth, requireAccountAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.projects")) return c.json(manageDenied, 403);
  const db = createDbClient(c.env);
  const existing = await db.getProject(c.req.param("id"), c.get("organizationId")!);
  if (!existing) return c.json({ error: "Project not found" }, 404);
  await db.deleteProject(c.req.param("id"));
  // The images are gone with the project, so its CDN pause marker must go too.
  await setProjectPauseMarker(c.env, existing.id, false);
  await db.logActivity({ user_id: c.get("userId"), action: "delete", resource: "project", resource_id: c.req.param("id") });
  return c.json({ message: "Project deleted" });
});

// POST /v1/projects/:id/pause
projects.post("/:id/pause", requireAuth, requireAccountAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.projects")) return c.json(manageDenied, 403);
  const db = createDbClient(c.env);
  const existing = await db.getProject(c.req.param("id"), c.get("organizationId")!);
  if (!existing) return c.json({ error: "Project not found" }, 404);
  const updated = await db.updateProject(c.req.param("id"), {
    paused_at: new Date().toISOString(),
    pause_reason: "manual",
  });
  // A paused project stops serving everywhere: the API refuses its keys and the
  // CDN refuses its images until it is resumed.
  await setProjectPauseMarker(c.env, existing.id, true);
  await db.logActivity({ user_id: c.get("userId"), project_id: existing.id, action: "pause", resource: "project", resource_id: existing.id });
  return c.json(await withStats(db, updated));
});

// POST /v1/projects/:id/resume
// Unpausing is a swap: the plan keeps its number of active projects, so the
// person has to pause one before another can serve again.
projects.post("/:id/resume", requireAuth, requireAccountAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.projects")) return c.json(manageDenied, 403);
  const db = createDbClient(c.env);
  const existing = await db.getProject(c.req.param("id"), c.get("organizationId")!);
  if (!existing) return c.json({ error: "Project not found" }, 404);
  const access = await projectAccess(db, c.env, c.get("organizationId")!);
  const blocker = resumeBlocker(access.gate, activeProjects(access.projects).length);
  if (blocker) {
    return c.json({ error: blocker, upgradeRequired: true, limit: access.gate.limit }, 402);
  }
  const updated = await db.updateProject(c.req.param("id"), { paused_at: null, pause_reason: null });
  await setProjectPauseMarker(c.env, existing.id, false);
  await db.logActivity({ user_id: c.get("userId"), project_id: existing.id, action: "resume", resource: "project", resource_id: existing.id });
  return c.json(await withStats(db, updated));
});

// GET /v1/projects/:id/stats
projects.get("/:id/stats", requireAuth, requireOrganization, async (c) => {
  const db = createDbClient(c.env);
  const project = await db.getProject(c.req.param("id"), c.get("organizationId")!);
  if (!project) return c.json({ error: "Project not found" }, 404);
  return c.json(await db.getImageStats(c.req.param("id")));
});

export default projects;
