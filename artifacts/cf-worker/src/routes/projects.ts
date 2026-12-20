import { Hono } from "hono";
import type { Env, AuthVariables } from "../types";
import { createDbClient } from "../lib/db";
import { requireAccountAuth, requireAuth, requireProjectAuth } from "../middleware/auth";
import { dispatchWebhook } from "./webhooks";
import { BillingError, getEntitlements } from "../lib/billing";

const projects = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

projects.use("/:id", requireAuth, requireProjectAuth);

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
    userId: project.user_id,
    createdAt: project.created_at,
    updatedAt: project.updated_at ?? null,
  };
}

async function withStats(db: ReturnType<typeof createDbClient>, project: any) {
  const stats = await db.getImageStats(project.id);
  return { ...toProject(project), imageCount: stats.totalImages, storageUsed: stats.storageUsed };
}

// GET /v1/projects
projects.get("/", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const list = c.get("authKind") === "project_key"
    ? [await db.getProject(c.get("projectId")!, c.get("userId"))].filter(Boolean)
    : await db.getProjects(c.get("userId"));
  const withStatsList = await Promise.all(list.map(p => withStats(db, p)));
  return c.json(withStatsList);
});

// POST /v1/projects
projects.post("/", requireAuth, requireAccountAuth, async (c) => {
  const { name, description } = await c.req.json().catch(() => ({}));
  if (!name) return c.json({ error: "name is required" }, 400);
  const db = createDbClient(c.env);
  let entitlements;
  try {
    entitlements = await getEntitlements(db, c.env, c.get("userId"));
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    return c.json({ error: error instanceof Error ? error.message : "Could not verify account plan." }, status as 400);
  }
  const existingProjects = await db.getProjects(c.get("userId"));
  if (existingProjects.length >= entitlements.tier.limits.projects) {
    return c.json({
      error: `Your ${entitlements.tier.name} plan allows up to ${entitlements.tier.limits.projects} projects.`,
      upgradeRequired: true,
      limit: entitlements.tier.limits.projects,
      tier: entitlements.tierKey,
    }, 402);
  }
  const project = await db.createProject({ name, slug: slugify(name), description, user_id: c.get("userId") });
  await db.logActivity({ user_id: c.get("userId"), project_id: project.id, action: "create", resource: "project", resource_id: project.id });
  c.executionCtx.waitUntil(dispatchWebhook(project.id, "project.created", project, c.env));
  return c.json({ ...toProject(project), imageCount: 0, storageUsed: 0 }, 201);
});

// GET /v1/projects/:id
projects.get("/:id", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const project = await db.getProject(c.req.param("id"), c.get("userId"));
  if (!project) return c.json({ error: "Project not found" }, 404);
  return c.json(await withStats(db, project));
});

// PATCH /v1/projects/:id
projects.patch("/:id", requireAuth, requireAccountAuth, async (c) => {
  const db = createDbClient(c.env);
  const existing = await db.getProject(c.req.param("id"), c.get("userId"));
  if (!existing) return c.json({ error: "Project not found" }, 404);
  const { name, description } = await c.req.json().catch(() => ({}));
  const updates: Record<string, unknown> = {};
  if (name != null) updates.name = name;
  if (description !== undefined) updates.description = description;
  const updated = await db.updateProject(c.req.param("id"), updates);
  return c.json(await withStats(db, updated));
});

// DELETE /v1/projects/:id
projects.delete("/:id", requireAuth, requireAccountAuth, async (c) => {
  const db = createDbClient(c.env);
  const existing = await db.getProject(c.req.param("id"), c.get("userId"));
  if (!existing) return c.json({ error: "Project not found" }, 404);
  await db.deleteProject(c.req.param("id"));
  await db.logActivity({ user_id: c.get("userId"), action: "delete", resource: "project", resource_id: c.req.param("id") });
  return c.json({ message: "Project deleted" });
});

// GET /v1/projects/:id/stats
projects.get("/:id/stats", requireAuth, async (c) => {
  const db = createDbClient(c.env);
  const project = await db.getProject(c.req.param("id"), c.get("userId"));
  if (!project) return c.json({ error: "Project not found" }, 404);
  return c.json(await db.getImageStats(c.req.param("id")));
});

export default projects;
