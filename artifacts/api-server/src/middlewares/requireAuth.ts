import type { Request, Response, NextFunction } from "express";
import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { apiKeysTable, apiRequestsTable, db, personalTokensTable, projectsTable, refreshTokensTable } from "@workspace/db";
import { hashToken, verifyAccessToken } from "../lib/auth";
import { resolveAccountOrganization, type OrganizationRole } from "../lib/organization-context";

export const DASHBOARD_ACCESS_COOKIE = "afucloud_dashboard_access";
export const DASHBOARD_REFRESH_COOKIE = "afucloud_dashboard_refresh";
export const DASHBOARD_CSRF_COOKIE = "afucloud_dashboard_csrf";
export const DASHBOARD_CSRF_HEADER = "x-afu-csrf";

export interface AuthRequest extends Request {
  userId?: string;
  userEmail?: string;
  sessionId?: string;
  authKind?: "dashboard_session" | "personal_token" | "project_key";
  projectId?: string;
  scopes?: string[];
  /** The organization this request acts in. */
  organizationId?: string;
  organizationRole?: OrganizationRole;
  /** The permissions the membership holds; owners hold every one implicitly. */
  organizationPermissions?: string[];
}

function safeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function hasValidCsrf(req: AuthRequest): boolean {
  const cookie = req.cookies?.[DASHBOARD_CSRF_COOKIE];
  const header = req.get(DASHBOARD_CSRF_HEADER);
  return typeof cookie === "string" && typeof header === "string" && safeEqual(cookie, header);
}

export function requireCsrf(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!hasValidCsrf(req)) {
    res.status(403).json({ error: "A valid dashboard CSRF token is required" });
    return;
  }
  next();
}

export function rejectDeveloperCredential(req: AuthRequest, res: Response, next: NextFunction): void {
  if (req.headers.authorization) {
    res.status(403).json({ error: "Developer API credentials cannot access dashboard session routes" });
    return;
  }
  next();
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (header) {
    if (!header.startsWith("Bearer ")) {
      res.status(401).json({ error: "Use a personal account token or project API key" });
      return;
    }

    const token = header.slice(7);
    try {
      verifyAccessToken(token);
      res.status(403).json({ error: "Dashboard sessions cannot be used as developer API tokens" });
      return;
    } catch {
      // Continue with the developer-token lookup below.
    }

    try {
      const tokenHash = hashToken(token);
      const [personalToken] = await db.select().from(personalTokensTable)
        .where(eq(personalTokensTable.tokenHash, tokenHash)).limit(1);
      if (personalToken) {
        if (personalToken.revokedAt || (personalToken.expiresAt && personalToken.expiresAt <= new Date())) {
          res.status(401).json({ error: "Invalid or expired token" });
          return;
        }
        req.userId = personalToken.userId;
        req.userEmail = "";
        req.authKind = "personal_token";
        // The token belongs to an organization; account routes keep that tenant
        // unless the caller names another one they belong to.
        if (personalToken.organizationId) req.organizationId = personalToken.organizationId;
        req.scopes = personalToken.scopes?.length ? personalToken.scopes : ["account:*"];
        await db.update(personalTokensTable).set({ lastUsedAt: new Date() })
          .where(eq(personalTokensTable.id, personalToken.id));
        next();
        return;
      }

      const [apiKey] = await db.select({
        id: apiKeysTable.id,
        projectId: apiKeysTable.projectId,
        userId: projectsTable.userId,
        organizationId: projectsTable.organizationId,
        scopes: apiKeysTable.scopes,
        pausedAt: projectsTable.pausedAt,
        pauseReason: projectsTable.pauseReason,
      }).from(apiKeysTable)
        .innerJoin(projectsTable, eq(projectsTable.id, apiKeysTable.projectId))
        .where(eq(apiKeysTable.keyHash, tokenHash)).limit(1);
      if (!apiKey) {
        res.status(401).json({ error: "Invalid or expired token" });
        return;
      }
      // A paused project answers nothing: the plan that allowed it lapsed, the
      // account is over its allowance, or the owner paused it by hand.
      if (apiKey.pausedAt) {
        res.status(402).json({
          error: "This project is paused, so it does not answer API requests. Resume it from the dashboard to keep serving.",
          projectPaused: true,
          pauseReason: apiKey.pauseReason ?? null,
        });
        return;
      }
      req.userId = apiKey.userId;
      req.userEmail = "";
      req.authKind = "project_key";
      req.projectId = apiKey.projectId;
      // A project key acts inside the project's organization, so the
      // project-scoped routes (images, analytics, webhooks, keys) resolve the
      // same tenant as the dashboard that owns the project.
      req.organizationId = apiKey.organizationId;
      req.scopes = apiKey.scopes ?? [];
      await db.update(apiKeysTable).set({ lastUsedAt: new Date() }).where(eq(apiKeysTable.id, apiKey.id));
      // Count the request for the dashboard once the response is known. The
      // write is best-effort and never blocks or fails the request.
      res.on("finish", () => {
        void db.insert(apiRequestsTable).values({
          userId: apiKey.userId,
          projectId: apiKey.projectId,
          apiKeyId: apiKey.id,
          method: req.method,
          path: req.originalUrl.split("?")[0],
          status: res.statusCode,
        }).catch(() => {});
      });
      next();
      return;
    } catch {
      res.status(401).json({ error: "Invalid or expired token" });
      return;
    }
  }

  const sessionToken = req.cookies?.[DASHBOARD_ACCESS_COOKIE];
  if (!sessionToken) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    const payload = verifyAccessToken(sessionToken);
    if (payload.sessionId) {
      // A session ends as soon as its refresh token is gone, so terminating a
      // device in account settings cuts that device off immediately.
      const [session] = await db.select({ expiresAt: refreshTokensTable.expiresAt })
        .from(refreshTokensTable)
        .where(eq(refreshTokensTable.id, payload.sessionId))
        .limit(1);
      if (!session || session.expiresAt <= new Date()) {
        res.status(401).json({ error: "Dashboard session ended" });
        return;
      }
    }
    req.userId = payload.userId;
    req.userEmail = payload.email;
    req.sessionId = payload.sessionId;
    req.authKind = "dashboard_session";
    req.scopes = ["account:*"];
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !hasValidCsrf(req)) {
      res.status(403).json({ error: "A valid dashboard CSRF token is required" });
      return;
    }
    next();
  } catch {
    res.status(401).json({ error: "Dashboard session expired" });
  }
}

export function requireDashboardSession(req: AuthRequest, res: Response, next: NextFunction): void {
  if (req.headers.authorization) {
    res.status(403).json({ error: "Developer API credentials cannot access dashboard session routes" });
    return;
  }
  void requireAuth(req, res, (error?: unknown) => {
    if (error) {
      next(error);
      return;
    }
    if (req.authKind !== "dashboard_session") {
      res.status(403).json({ error: "A dashboard session is required" });
      return;
    }
    next();
  });
}

export async function requireAccountAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  if (
    req.authKind !== "dashboard_session" &&
    !(req.authKind === "personal_token" && req.scopes?.includes("account:*"))
  ) {
    res.status(403).json({ error: "An account access token is required for this operation" });
    return;
  }

  const requestedHeader = req.headers["x-afu-organization"];
  const resolution = await resolveAccountOrganization(
    req.userId!,
    // A token already names its organization; the header overrides it only when
    // the caller belongs to the one it asks for.
    (typeof requestedHeader === "string" ? requestedHeader : undefined) ?? req.organizationId,
  );
  if ("error" in resolution) {
    res.status(resolution.error.status).json({ error: resolution.error.message });
    return;
  }

  req.organizationId = resolution.membership.organizationId;
  req.organizationRole = resolution.membership.role;
  req.organizationPermissions = resolution.membership.permissions;
  next();
}

/**
 * The organization a request acts in, for routes a project key may also reach.
 * A project key already carries its project's organization; a dashboard request
 * resolves it from the header or the caller's first membership.
 */
export async function requireOrganization(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  if (req.organizationId) {
    next();
    return;
  }
  const requestedHeader = req.headers["x-afu-organization"];
  const resolution = await resolveAccountOrganization(
    req.userId!,
    typeof requestedHeader === "string" ? requestedHeader : undefined,
  );
  if ("error" in resolution) {
    res.status(resolution.error.status).json({ error: resolution.error.message });
    return;
  }
  req.organizationId = resolution.membership.organizationId;
  req.organizationRole = resolution.membership.role;
  req.organizationPermissions = resolution.membership.permissions;
  next();
}

/**
 * What this request's organization granted the caller. Owners hold every
 * permission; everyone else holds exactly what the organization chose for them.
 */
export function hasOrganizationPermission(req: AuthRequest, permission: string): boolean {
  return req.organizationRole === "owner" || (req.organizationPermissions ?? []).includes(permission);
}

export function requireProjectAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const projectId = req.params.projectId ?? req.params.id ?? req.params.containerId;
  if (req.authKind === "project_key" && req.projectId !== projectId) {
    res.status(403).json({ error: "This API key is restricted to its project" });
    return;
  }
  next();
}
