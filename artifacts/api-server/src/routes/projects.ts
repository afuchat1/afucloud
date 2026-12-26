import { Router, type IRouter } from "express";
import { eq, and, sql, isNull, count } from "drizzle-orm";
import { db, projectsTable, imagesTable, apiRequestsTable } from "@workspace/db";
import { requireAccountAuth, requireAuth, requireProjectAuth, type AuthRequest } from "../middlewares/requireAuth";
import { enforceProjectPauses, projectAccess } from "../lib/project-access";
import { activeProjects, resumeBlocker } from "@workspace/hosting-core";

const router: IRouter = Router();

function slugify(name: string): string {
  return name.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 60) + "-" + Math.random().toString(36).slice(2, 6);
}

async function getProjectWithStats(id: string, userId: string) {
  const [project] = await db.select().from(projectsTable)
    .where(and(eq(projectsTable.id, id), eq(projectsTable.userId, userId))).limit(1);
  if (!project) return null;

  const [statsRow] = await db.select({
    imageCount: count(imagesTable.id),
    storageUsed: sql<number>`coalesce(sum(${imagesTable.size}), 0)`,
  }).from(imagesTable).where(and(eq(imagesTable.projectId, id), isNull(imagesTable.deletedAt)));

  return { ...project, imageCount: Number(statsRow?.imageCount ?? 0), storageUsed: Number(statsRow?.storageUsed ?? 0) };
}

// GET /v1/projects
router.get("/v1/projects", requireAuth, async (req: AuthRequest, res): Promise<void> => {
  // Opening the dashboard applies the plan, so a lapsed subscription or a
  // smaller plan pauses what it no longer covers before the list is shown.
  const projects = req.authKind === "project_key"
    ? await db.select().from(projectsTable).where(and(eq(projectsTable.id, req.projectId!), eq(projectsTable.userId, req.userId!)))
    : (await enforceProjectPauses(req.userId!)).projects;
  const withStats = await Promise.all(projects.map(async (p) => {
    const [s] = await db.select({
      imageCount: count(imagesTable.id),
      storageUsed: sql<number>`coalesce(sum(${imagesTable.size}), 0)`,
    }).from(imagesTable).where(and(eq(imagesTable.projectId, p.id), isNull(imagesTable.deletedAt)));
    return { ...p, imageCount: Number(s?.imageCount ?? 0), storageUsed: Number(s?.storageUsed ?? 0) };
  }));
  res.json(withStats);
});

// POST /v1/projects
router.post("/v1/projects", requireAuth, requireAccountAuth, async (req: AuthRequest, res): Promise<void> => {
  const { name, description } = req.body ?? {};
  if (!name) { res.status(400).json({ error: "name is required" }); return; }
  const access = await projectAccess(req.userId!);
  if (activeProjects(access.projects.map(project => ({
    id: project.id,
    created_at: project.createdAt ? new Date(project.createdAt).toISOString() : null,
    paused_at: project.pausedAt ? new Date(project.pausedAt).toISOString() : null,
  }))).length >= access.gate.limit) {
    res.status(402).json({
      error: `Your ${access.gate.planName} plan keeps ${access.gate.limit} projects active. Pause one or upgrade to add another.`,
      upgradeRequired: true,
      limit: access.gate.limit,
    });
    return;
  }
  const slug = slugify(name);
  const [project] = await db.insert(projectsTable).values({ name, slug, description, userId: req.userId! }).returning();
  res.status(201).json({ ...project, imageCount: 0, storageUsed: 0 });
});

// GET /v1/projects/:id
router.get("/v1/projects/:id", requireAuth, requireProjectAuth, async (req: AuthRequest, res): Promise<void> => {
  const project = await getProjectWithStats(req.params.id as string, req.userId!);
  if (!project) { res.status(404).json({ error: "Project not found" }); return; }
  res.json(project);
});

// PATCH /v1/projects/:id
router.patch("/v1/projects/:id", requireAuth, requireAccountAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = req.params.id as string;
  const [existing] = await db.select().from(projectsTable).where(and(eq(projectsTable.id, id), eq(projectsTable.userId, req.userId!))).limit(1);
  if (!existing) { res.status(404).json({ error: "Project not found" }); return; }
  const { name, description } = req.body ?? {};
  const updates: Record<string, unknown> = {};
  if (name != null) updates.name = name;
  if (description !== undefined) updates.description = description;
  const [updated] = await db.update(projectsTable).set(updates).where(eq(projectsTable.id, id)).returning();
  const project = await getProjectWithStats(updated.id, req.userId!);
  res.json(project);
});

// DELETE /v1/projects/:id
router.delete("/v1/projects/:id", requireAuth, requireAccountAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = req.params.id as string;
  const [existing] = await db.select().from(projectsTable).where(and(eq(projectsTable.id, id), eq(projectsTable.userId, req.userId!))).limit(1);
  if (!existing) { res.status(404).json({ error: "Project not found" }); return; }
  await db.delete(projectsTable).where(eq(projectsTable.id, id));
  res.json({ message: "Project deleted" });
});

// POST /v1/projects/:id/pause
router.post("/v1/projects/:id/pause", requireAuth, requireAccountAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = req.params.id as string;
  const [existing] = await db.select().from(projectsTable).where(and(eq(projectsTable.id, id), eq(projectsTable.userId, req.userId!))).limit(1);
  if (!existing) { res.status(404).json({ error: "Project not found" }); return; }
  await db.update(projectsTable).set({ pausedAt: new Date(), pauseReason: "manual" })
    .where(and(eq(projectsTable.id, id), eq(projectsTable.userId, req.userId!)));
  res.json(await getProjectWithStats(id, req.userId!));
});

// POST /v1/projects/:id/resume
// Unpausing is a swap: the plan keeps its number of active projects, so the
// person has to pause one before another can serve again.
router.post("/v1/projects/:id/resume", requireAuth, requireAccountAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = req.params.id as string;
  const [existing] = await db.select().from(projectsTable).where(and(eq(projectsTable.id, id), eq(projectsTable.userId, req.userId!))).limit(1);
  if (!existing) { res.status(404).json({ error: "Project not found" }); return; }
  const access = await projectAccess(req.userId!);
  const activeCount = access.projects.filter(project => !project.pausedAt).length;
  const blocker = resumeBlocker(access.gate, activeCount);
  if (blocker) {
    res.status(402).json({ error: blocker, upgradeRequired: true, limit: access.gate.limit });
    return;
  }
  await db.update(projectsTable).set({ pausedAt: null, pauseReason: null })
    .where(and(eq(projectsTable.id, id), eq(projectsTable.userId, req.userId!)));
  res.json(await getProjectWithStats(id, req.userId!));
});

// GET /v1/projects/:id/stats
router.get("/v1/projects/:id/stats", requireAuth, requireProjectAuth, async (req: AuthRequest, res): Promise<void> => {
  const id = req.params.id as string;
  const [existing] = await db.select().from(projectsTable).where(and(eq(projectsTable.id, id), eq(projectsTable.userId, req.userId!))).limit(1);
  if (!existing) { res.status(404).json({ error: "Project not found" }); return; }
  const [s] = await db.select({
    imageCount: count(imagesTable.id),
    storageUsed: sql<number>`coalesce(sum(${imagesTable.size}), 0)`,
  }).from(imagesTable).where(and(eq(imagesTable.projectId, id), isNull(imagesTable.deletedAt)));
  const [deleted] = await db.select({ deletedImages: count(imagesTable.id) }).from(imagesTable)
    .where(and(eq(imagesTable.projectId, id), sql`${imagesTable.deletedAt} is not null`));
  const [fav] = await db.select({ favoriteImages: count(imagesTable.id) }).from(imagesTable)
    .where(and(eq(imagesTable.projectId, id), eq(imagesTable.favorite, true), isNull(imagesTable.deletedAt)));
  const [requestRow] = await db.select({ apiRequests: count(apiRequestsTable.id) }).from(apiRequestsTable)
    .where(eq(apiRequestsTable.projectId, id));
  res.json({
    totalImages: Number(s?.imageCount ?? 0),
    storageUsed: Number(s?.storageUsed ?? 0),
    bandwidth: 0,
    apiRequests: Number(requestRow?.apiRequests ?? 0),
    deletedImages: Number(deleted?.deletedImages ?? 0),
    favoriteImages: Number(fav?.favoriteImages ?? 0),
  });
});

export default router;
