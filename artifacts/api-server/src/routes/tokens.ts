import { Router, type IRouter } from "express";
import { and, eq } from "drizzle-orm";
import { db, personalTokensTable } from "@workspace/db";
import {
  hasOrganizationPermission,
  requireAccountAuth,
  requireAuth,
  type AuthRequest,
} from "../middlewares/requireAuth";
import { generateTokenWithPrefix } from "../lib/auth";

const router: IRouter = Router();

/** Issuing or revoking a token needs the organization's developer.keys permission. */
const manageDenied = { error: "Your organization has not given you permission to manage API tokens." };

function toToken(t: typeof personalTokensTable.$inferSelect) {
  return {
    id: t.id, name: t.name, description: t.description, prefix: t.prefix,
    scopes: t.scopes ?? [],
    expiresAt: t.expiresAt?.toISOString() ?? null,
    lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
    revokedAt: t.revokedAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
  };
}

// GET /v1/tokens — every token of the organization, whoever issued it.
router.get("/v1/tokens", requireAuth, requireAccountAuth, async (req: AuthRequest, res): Promise<void> => {
  const tokens = await db.select().from(personalTokensTable)
    .where(eq(personalTokensTable.organizationId, req.organizationId!));
  res.json(tokens.map(toToken));
});

// POST /v1/tokens
router.post("/v1/tokens", requireAuth, requireAccountAuth, async (req: AuthRequest, res): Promise<void> => {
  if (!hasOrganizationPermission(req, "developer.keys")) { res.status(403).json(manageDenied); return; }
  const { name, description, expiresAt } = req.body ?? {};
  const scopes = Array.isArray(req.body?.scopes) ? req.body.scopes : ["account:*"];
  if (!scopes.every((scope: unknown) => typeof scope === "string")) {
    res.status(400).json({ error: "scopes must be an array of strings" });
    return;
  }
  if (!name) { res.status(400).json({ error: "name is required" }); return; }
  const { raw, hashed, prefix } = generateTokenWithPrefix("afu_pat");
  const [token] = await db.insert(personalTokensTable).values({
    organizationId: req.organizationId!,
    userId: req.userId!,
    name,
    description,
    prefix,
    tokenHash: hashed,
    scopes,
    expiresAt: expiresAt ? new Date(expiresAt) : null,
  }).returning();
  res.status(201).json({ ...toToken(token), secret: raw });
});

// DELETE /v1/tokens/:id — any member with the permission may revoke a token.
router.delete("/v1/tokens/:id", requireAuth, requireAccountAuth, async (req: AuthRequest, res): Promise<void> => {
  if (!hasOrganizationPermission(req, "developer.keys")) { res.status(403).json(manageDenied); return; }
  const id = req.params.id as string;
  const [deleted] = await db.delete(personalTokensTable).where(and(
    eq(personalTokensTable.id, id),
    eq(personalTokensTable.organizationId, req.organizationId!),
  )).returning();
  if (!deleted) { res.status(404).json({ error: "Token not found" }); return; }
  res.json({ message: "Token revoked" });
});

export default router;
