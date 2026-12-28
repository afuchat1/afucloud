import { Hono } from "hono";
import type { Env, AuthVariables } from "../types";
import { createDbClient } from "../lib/db";
import { hasOrganizationPermission, requireAccountAuth, requireAuth } from "../middleware/auth";
import { hashToken } from "../lib/auth";
import { BillingError, getOrganizationEntitlements } from "../lib/billing";

const apikeys = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

function toApiKey(k: any, secret?: string, requestCount?: number) {
  return {
    id: k.id,
    projectId: k.project_id,
    name: k.name,
    environment: k.environment,
    prefix: k.prefix,
    scopes: k.scopes ?? [],
    lastUsedAt: k.last_used_at ?? null,
    createdAt: k.created_at,
    ...(typeof requestCount === "number" ? { requestCount } : {}),
    ...(secret ? { secret } : {}),
  };
}

function toApiRequest(row: any) {
  return {
    id: row.id,
    method: row.method,
    path: row.path,
    status: row.status ?? null,
    createdAt: row.created_at,
  };
}

// GET /v1/projects/:projectId/api-keys
apikeys.get("/", requireAuth, requireAccountAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const db = createDbClient(c.env);
  const project = await db.getProject(projectId, c.get("organizationId")!);
  if (!project) return c.json({ error: "Project not found" }, 404);
  const keys = await db.getApiKeys(projectId);
  const counts = await Promise.all(keys.map(k => db.countApiRequests(k.id).catch(() => 0)));
  return c.json(keys.map((k, index) => toApiKey(k, undefined, counts[index])));
});

/** A project's keys belong to the project, so changing them needs cloud.projects. */
const manageDenied = { error: "Your organization has not given you permission to change image projects." };

// POST /v1/projects/:projectId/api-keys
apikeys.post("/", requireAuth, requireAccountAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.projects")) return c.json(manageDenied, 403);
  const projectId = c.req.param("projectId")!;
  const db = createDbClient(c.env);
  const project = await db.getProject(projectId, c.get("organizationId")!);
  if (!project) return c.json({ error: "Project not found" }, 404);
  const { name, environment = "development", scopes = [] } = await c.req.json().catch(() => ({}));
  if (!name) return c.json({ error: "name is required" }, 400);
  let entitlements;
  try {
    entitlements = await getOrganizationEntitlements(db, c.env, c.get("organizationId")!);
  } catch (error) {
    const status = error instanceof BillingError ? error.status : 502;
    return c.json({ error: error instanceof Error ? error.message : "Could not verify account plan." }, status as 400);
  }
  const keyCount = await db.getApiKeyCountForOrganization(c.get("organizationId")!);
  if (keyCount >= entitlements.tier.limits.apiKeys) {
    return c.json({
      error: `Your ${entitlements.tier.name} plan allows up to ${entitlements.tier.limits.apiKeys} API keys.`,
      upgradeRequired: true,
      limit: entitlements.tier.limits.apiKeys,
      tier: entitlements.tierKey,
    }, 402);
  }
  const envShort = environment === "production" ? "prod" : environment === "testing" ? "test" : "dev";
  const rawKey = `afu_${envShort}_${crypto.randomUUID().replace(/-/g, "")}`;
  const prefix = rawKey.slice(0, 16);
  const key_hash = await hashToken(rawKey);
  const key = await db.createApiKey({ project_id: projectId, name, environment, prefix, key_hash, scopes });
  await db.logActivity({ user_id: c.get("userId"), project_id: projectId, action: "create", resource: "api_key", resource_id: key.id });
  return c.json(toApiKey(key, rawKey), 201);
});

// GET /v1/projects/:projectId/api-keys/:keyId/requests — recent authenticated
// requests served by one key, newest first.
apikeys.get("/:keyId/requests", requireAuth, requireAccountAuth, async (c) => {
  const projectId = c.req.param("projectId")!;
  const keyId = c.req.param("keyId")!;
  const db = createDbClient(c.env);
  const project = await db.getProject(projectId, c.get("organizationId")!);
  if (!project) return c.json({ error: "Project not found" }, 404);
  const keys = await db.getApiKeys(projectId);
  const key = keys.find((item: any) => item.id === keyId);
  if (!key) return c.json({ error: "API key not found" }, 404);
  const limitParam = Number(c.req.query("limit"));
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(Math.floor(limitParam), 100) : 50;
  try {
    const [rows, total] = await Promise.all([
      db.getApiRequests(keyId, limit),
      db.countApiRequests(keyId).catch(() => 0),
    ]);
    return c.json({ total, requests: rows.map(toApiRequest) });
  } catch {
    return c.json({ error: "Could not load API requests" }, 502);
  }
});

// DELETE /v1/projects/:projectId/api-keys/:keyId
apikeys.delete("/:keyId", requireAuth, requireAccountAuth, async (c) => {
  if (!hasOrganizationPermission(c, "cloud.projects")) return c.json(manageDenied, 403);
  const projectId = c.req.param("projectId")!;
  const keyId = c.req.param("keyId")!;
  const db = createDbClient(c.env);
  const project = await db.getProject(projectId, c.get("organizationId")!);
  if (!project) return c.json({ error: "Project not found" }, 404);
  await db.revokeApiKey(keyId, projectId);
  await db.logActivity({ user_id: c.get("userId"), project_id: projectId, action: "revoke", resource: "api_key", resource_id: keyId });
  return c.json({ message: "API key revoked" });
});

export default apikeys;
