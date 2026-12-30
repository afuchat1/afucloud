// Lightweight Supabase REST API client for Cloudflare Workers
import type { Env } from "../types";

export type DbClient = ReturnType<typeof createDbClient>;

export function createDbClient(env: Env) {
  const baseUrl = `${env.SUPABASE_URL}/rest/v1`;
  const schema = env.SUPABASE_DB_SCHEMA ?? "afucloud";
  const headers: Record<string, string> = {
    apikey: env.SUPABASE_SERVICE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}`,
    "Content-Type": "application/json",
    "Accept-Profile": schema,
    "Content-Profile": schema,
  };

  async function request(
    path: string,
    method = "GET",
    body?: unknown,
    extraHeaders?: Record<string, string>,
    profileSchema = schema,
  ): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...headers,
        "Accept-Profile": profileSchema,
        "Content-Profile": profileSchema,
        ...extraHeaders,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  async function fetchAllRows<T>(path: string, pageSize = 1000): Promise<T[]> {
    const rows: T[] = [];
    const separator = path.includes("?") ? "&" : "?";

    for (let offset = 0; ; offset += pageSize) {
      const response = await request(`${path}${separator}limit=${pageSize}&offset=${offset}`);
      if (!response.ok) throw new Error(`Supabase query failed: HTTP ${response.status}`);
      const page = await response.json() as T[];
      rows.push(...page);
      if (page.length < pageSize) return rows;
    }
  }

  async function checkedRows<T>(response: Response, operation: string): Promise<T[]> {
    if (!response.ok) throw new Error(`${operation} failed: HTTP ${response.status}`);
    return response.json() as Promise<T[]>;
  }

  async function getUserById(id: string) {
    const r = await request(`/profiles?user_id=eq.${id}&limit=1`, "GET", undefined, undefined, "accounts");
    if (!r.ok) throw new Error(`Shared profile lookup failed: HTTP ${r.status}`);
    const rows = await r.json() as any[];
    return rows[0] ?? null;
  }

  async function linkUnlinkedUser(id: string, userId: string, email: string) {
    const r = await request(
      `/profiles?id=eq.${encodeURIComponent(id)}&email=eq.${encodeURIComponent(email)}&user_id=is.null`,
      "PATCH",
      { user_id: userId, email_verified: true },
      { Prefer: "return=representation" },
      "accounts",
    );
    if (!r.ok) throw new Error(`Shared profile link failed: HTTP ${r.status}`);
    const rows = await r.json() as any[];
    return rows[0] ?? null;
  }

  return {
    // ── Users ──────────────────────────────────────────────────────────────
    async getUserByEmail(email: string) {
      const r = await request(`/profiles?email=ilike.${encodeURIComponent(email)}&limit=1`, "GET", undefined, undefined, "accounts");
      if (!r.ok) throw new Error(`Shared profile lookup failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async getUserById(id: string) {
      return getUserById(id);
    },
    async linkUnlinkedUser(id: string, userId: string, email: string) {
      return linkUnlinkedUser(id, userId, email);
    },
    async createUser(data: {
      id?: string;
      user_id: string;
      email: string;
      name: string;
      email_verified?: boolean;
    }) {
      const r = await request("/profiles", "POST", data, { Prefer: "return=representation" }, "accounts");
      if (!r.ok) {
        // Supabase's auth trigger can create this profile concurrently with
        // the sign-in/signup repair path. Only recover when the conflicting
        // row belongs to this exact Auth user; never attach by email alone.
        if (r.status === 409) {
          const existing = await getUserById(data.user_id);
          if (existing) return existing;

          // PostgREST's duplicate response can identify the conflicting
          // constraint. Log only schema metadata, never its key values.
          const conflict = await r.clone().json().catch(() => ({})) as {
            code?: unknown;
            message?: unknown;
            details?: unknown;
          };
          const message = typeof conflict.message === "string" ? conflict.message : "";
          const details = typeof conflict.details === "string" ? conflict.details : "";
          const rawConstraint = message.match(/unique constraint ["']([^"']+)["']/i)?.[1];
          const rawColumns = details.match(/Key \(([^)]+)\)=/)?.[1];
          const constraint = rawConstraint && /^[A-Za-z0-9_.]+$/.test(rawConstraint) ? rawConstraint : null;
          const keyColumns = rawColumns
            ?.split(",")
            .map((column) => column.trim())
            .filter((column) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(column)) ?? [];
          console.warn("[AfuCloud Auth] shared profile insert conflict", {
            code: typeof conflict.code === "string" ? conflict.code : null,
            constraint,
            keyColumns,
          });
        }
        throw new Error(`Shared profile creation failed: HTTP ${r.status}`);
      }
      const rows = await r.json() as any[];
      if (!rows[0]) throw new Error("Shared profile creation returned no row");
      return rows[0];
    },
    async updateUser(id: string, data: Record<string, unknown>) {
      const r = await request(`/profiles?user_id=eq.${id}`, "PATCH", data, { Prefer: "return=representation" }, "accounts");
      if (!r.ok) throw new Error(`Shared profile update failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0];
    },
    /**
     * Sets the auto-generated shared handle only while the profile has none, so
     * a username a person chose is never replaced. `conflict` reports a handle
     * another account already owns; `row` is absent when the profile already
     * had one.
     */
    async assignUsernameIfMissing(id: string, username: string) {
      const r = await request(
        `/profiles?user_id=eq.${encodeURIComponent(id)}&username=is.null`,
        "PATCH",
        { username },
        { Prefer: "return=representation" },
        "accounts",
      );
      if (r.status === 409) return { conflict: true as const };
      if (!r.ok) throw new Error(`Shared profile username update failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return { row: rows[0] ?? null };
    },

    /**
     * AfuChat shows the handle on its own profile row, which its signup trigger
     * fills with `user_` plus the first characters of the account id. Replacing
     * that generated handle with the shared identifier makes the same name show
     * in AfuChat; a handle the person already chose never matches and is left
     * alone.
     */
    async assignPublicHandle(id: string, handle: string) {
      const generated = `user_${id.slice(0, 8)}`;
      const r = await request(
        `/profiles?id=eq.${encodeURIComponent(id)}&handle=eq.${encodeURIComponent(generated)}`,
        "PATCH",
        { handle },
        undefined,
        "public",
      );
      if (!r.ok && r.status !== 409) throw new Error(`AfuChat profile handle update failed: HTTP ${r.status}`);
      return r.ok;
    },

    // ── Refresh Tokens ──────────────────────────────────────────────────────
    async getRefreshToken(tokenHash: string) {
      const r = await request(`/refresh_tokens?token_hash=eq.${encodeURIComponent(tokenHash)}&limit=1`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async createRefreshToken(data: {
      user_id: string;
      token_hash: string;
      expires_at: string;
      ip?: string | null;
      user_agent?: string | null;
    }) {
      const r = await request("/refresh_tokens", "POST", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async getRefreshTokenById(id: string) {
      const r = await request(`/refresh_tokens?id=eq.${encodeURIComponent(id)}&limit=1`);
      if (!r.ok) throw new Error(`Session lookup failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async deleteRefreshTokensByDevice(userId: string, ip: string, userAgent: string | null) {
      const device = userAgent === null
        ? "user_agent=is.null"
        : `user_agent=eq.${encodeURIComponent(userAgent)}`;
      await request(
        `/refresh_tokens?user_id=eq.${encodeURIComponent(userId)}&ip=eq.${encodeURIComponent(ip)}&${device}`,
        "DELETE",
      );
    },
    async deleteRefreshToken(id: string) {
      await request(`/refresh_tokens?id=eq.${id}`, "DELETE");
    },
    async deleteRefreshTokenByHash(tokenHash: string) {
      await request(`/refresh_tokens?token_hash=eq.${encodeURIComponent(tokenHash)}`, "DELETE");
    },
    async deleteRefreshTokensByUserId(userId: string) {
      await request(`/refresh_tokens?user_id=eq.${encodeURIComponent(userId)}`, "DELETE");
    },

    // ── Password resets ─────────────────────────────────────────────────────
    async createPasswordResetToken(data: {
      user_id: string;
      token_hash: string;
      expires_at: string;
      requested_ip?: string | null;
    }) {
      const r = await request("/password_reset_tokens", "POST", data, { Prefer: "return=representation" });
      if (!r.ok) throw new Error(`Password reset link could not be created: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async getPasswordResetToken(tokenHash: string) {
      const r = await request(`/password_reset_tokens?token_hash=eq.${encodeURIComponent(tokenHash)}&limit=1`);
      if (!r.ok) throw new Error(`Password reset lookup failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async markPasswordResetTokenUsed(id: string) {
      await request(`/password_reset_tokens?id=eq.${encodeURIComponent(id)}`, "PATCH", {
        used_at: new Date().toISOString(),
      });
    },
    async deleteUnusedPasswordResetTokens(userId: string) {
      await request(
        `/password_reset_tokens?user_id=eq.${encodeURIComponent(userId)}&used_at=is.null`,
        "DELETE",
      );
    },

    // ── Sign-in IP history ──────────────────────────────────────────────────
    /**
     * Whether this device has already signed in to the account. A device is its
     * user-agent: a phone's address changes on a mobile network every few
     * minutes, so an address cannot tell two sign-ins apart.
     */
    async hasLoginDevice(userId: string, userAgent: string | null) {
      const device = userAgent === null
        ? "user_agent=is.null"
        : `user_agent=eq.${encodeURIComponent(userAgent)}`;
      const r = await request(
        `/login_ips?user_id=eq.${encodeURIComponent(userId)}&${device}&select=id&limit=1`,
      );
      if (!r.ok) throw new Error(`Sign-in device lookup failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows.length > 0;
    },
    async recordLoginIp(data: {
      user_id: string;
      ip: string;
      user_agent: string | null;
      location_city?: string | null;
      location_country?: string | null;
      location_country_code?: string | null;
    }) {
      const r = await request(
        "/login_ips?on_conflict=user_id,ip,user_agent",
        "POST",
        data,
        { Prefer: "resolution=ignore-duplicates,return=representation" },
      );
      if (!r.ok) throw new Error(`Sign-in address could not be recorded: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      if (rows[0]) return rows[0];
      // A known device signed in again: keep it in the list, but mark it seen.
      const device = data.user_agent === null
        ? "user_agent=is.null"
        : `user_agent=eq.${encodeURIComponent(data.user_agent)}`;
      await request(
        `/login_ips?user_id=eq.${encodeURIComponent(data.user_id)}&ip=eq.${encodeURIComponent(data.ip)}&${device}`,
        "PATCH",
        { last_seen_at: new Date().toISOString() },
      );
      return null;
    },
    async getLoginIps(userId: string, limit = 10) {
      const r = await request(
        `/login_ips?user_id=eq.${encodeURIComponent(userId)}&order=last_seen_at.desc&limit=${limit}`,
      );
      if (!r.ok) throw new Error(`Sign-in history lookup failed: HTTP ${r.status}`);
      return r.json() as Promise<any[]>;
    },
    async getLoginIp(id: string, userId: string) {
      const r = await request(
        `/login_ips?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}&limit=1`,
      );
      if (!r.ok) throw new Error(`Sign-in lookup failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async deleteLoginIp(id: string) {
      await request(`/login_ips?id=eq.${encodeURIComponent(id)}`, "DELETE");
    },

    // ── Projects ────────────────────────────────────────────────────────────
    // Projects belong to an organization: every member with the matching
    // permission sees the same list, whoever created each project.
    async getProjects(organizationId: string) {
      const r = await request(`/projects?organization_id=eq.${encodeURIComponent(organizationId)}&order=created_at.desc`);
      return r.json() as Promise<any[]>;
    },
    async getProject(id: string, organizationId: string) {
      const r = await request(
        `/projects?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}&limit=1`,
      );
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async getProjectOwnerId(id: string) {
      const r = await request(`/projects?id=eq.${encodeURIComponent(id)}&select=user_id&limit=1`);
      const rows = await r.json() as Array<{ user_id?: string }>;
      return rows[0]?.user_id ?? null;
    },
    /** Owner, tenant and pause state, so an API-key request can be refused when paused. */
    async getProjectAccess(id: string) {
      const r = await request(
        `/projects?id=eq.${encodeURIComponent(id)}&select=user_id,organization_id,paused_at,pause_reason&limit=1`,
      );
      const rows = await r.json() as Array<{
        user_id?: string;
        organization_id?: string | null;
        paused_at?: string | null;
        pause_reason?: string | null;
      }>;
      return rows[0] ?? null;
    },
    /** Every project with its organization, for the daily plan sweep. */
    async getProjectsForPlanSweep() {
      return fetchAllRows<{
        id: string;
        user_id: string;
        organization_id: string;
        created_at: string | null;
        paused_at: string | null;
      }>("/projects?select=id,user_id,organization_id,created_at,paused_at&order=created_at.desc");
    },
    async createProject(data: {
      name: string;
      slug: string;
      description?: string;
      user_id: string;
      organization_id: string;
    }) {
      const r = await request("/projects", "POST", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async updateProject(id: string, data: Record<string, unknown>) {
      const r = await request(`/projects?id=eq.${id}`, "PATCH", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async deleteProject(id: string) {
      await request(`/projects?id=eq.${id}`, "DELETE");
    },

    // ── Images ──────────────────────────────────────────────────────────────
    async getImages(projectId: string, filters: Record<string, string> = {}) {
      let q = `/images?project_id=eq.${projectId}&deleted_at=is.null&order=created_at.desc`;
      if (filters.search) q += `&name=ilike.*${filters.search}*`;
      if (filters.format) q += `&format=eq.${filters.format}`;
      // One library holds every kind of media, so a caller can ask for only the
      // videos, the audio, or the plain files.
      if (filters.kind) q += `&media_kind=eq.${filters.kind}`;
      if (filters.album) q += `&album=eq.${filters.album}`;
      if (filters.favorite === "true") q += `&favorite=eq.true`;
      const limit = Math.min(200, parseInt(filters.limit ?? "50", 10) || 50);
      const page = Math.max(1, parseInt(filters.page ?? "1", 10) || 1);
      q += `&limit=${limit}&offset=${(page - 1) * limit}`;
      const r = await request(q, "GET", undefined, { Prefer: "count=exact" });
      const totalHeader = r.headers.get("Content-Range")?.split("/")[1];
      const rows = await r.json() as any[];
      return { images: rows, total: totalHeader ? parseInt(totalHeader, 10) : rows.length };
    },
    async getImage(id: string, projectId: string) {
      const r = await request(`/images?id=eq.${id}&project_id=eq.${projectId}&limit=1`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async getDeletedImages(projectId: string) {
      const r = await request(`/images?project_id=eq.${projectId}&deleted_at=not.is.null&order=deleted_at.desc`);
      return r.json() as Promise<any[]>;
    },
    async createImage(data: Record<string, unknown>) {
      const r = await request("/images", "POST", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async updateImage(id: string, data: Record<string, unknown>) {
      const r = await request(`/images?id=eq.${id}`, "PATCH", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async softDeleteImage(id: string) {
      const r = await request(`/images?id=eq.${id}`, "PATCH", { deleted_at: new Date().toISOString() }, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async restoreImage(id: string) {
      const r = await request(`/images?id=eq.${id}`, "PATCH", { deleted_at: null }, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async hardDeleteImage(id: string) {
      const r = await request(`/images?id=eq.${id}`, "DELETE", undefined, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async emptyTrash(projectId: string) {
      const r = await request(
        `/images?project_id=eq.${projectId}&deleted_at=not.is.null`,
        "DELETE",
        undefined,
        { Prefer: "return=representation" },
      );
      return r.json() as Promise<any[]>;
    },
    /** Exact number of authenticated developer-API requests for a project. */
    async countProjectApiRequests(projectId: string) {
      const r = await request(
        `/api_requests?project_id=eq.${encodeURIComponent(projectId)}&select=id`,
        "HEAD",
        undefined,
        { Prefer: "count=exact", Range: "0-0" },
      );
      if (!r.ok) return 0;
      const total = Number((r.headers.get("content-range") ?? "").split("/")[1]);
      return Number.isFinite(total) ? total : 0;
    },
    async getImageStats(projectId: string) {
      const [all, deleted, apiRequests] = await Promise.all([
        fetchAllRows<{ size: number | null; favorite: boolean }>(
          `/images?project_id=eq.${encodeURIComponent(projectId)}&deleted_at=is.null&select=size,favorite`,
        ),
        fetchAllRows<{ id: string }>(
          `/images?project_id=eq.${encodeURIComponent(projectId)}&deleted_at=not.is.null&select=id`,
        ),
        request(
          `/api_requests?project_id=eq.${encodeURIComponent(projectId)}&select=id`,
          "HEAD",
          undefined,
          { Prefer: "count=exact", Range: "0-0" },
        ).then((r) => {
          const total = Number((r.headers.get("content-range") ?? "").split("/")[1]);
          return r.ok && Number.isFinite(total) ? total : 0;
        }).catch(() => 0),
      ]);
      return {
        totalImages: all.length,
        storageUsed: all.reduce((sum, image) => sum + (image.size ?? 0), 0),
        favoriteImages: all.filter(image => image.favorite).length,
        deletedImages: deleted.length,
        apiRequests,
        bandwidth: 0,
      };
    },
    /** Image bytes across every project the account owns, trash included. */
    async getAccountStorageUsed(organizationId: string) {
      const projects = await fetchAllRows<{ id: string }>(
        `/projects?organization_id=eq.${encodeURIComponent(organizationId)}&select=id`,
      );
      if (projects.length === 0) return 0;
      const projectIds = projects.map(project => project.id).join(",");
      const images = await fetchAllRows<{ size: number | null }>(
        `/images?project_id=in.(${projectIds})&select=size`,
      );
      return images.reduce((sum, image) => sum + (image.size ?? 0), 0);
    },
    async getImageUploadEvents(projectIds: string[], since: Date) {
      if (projectIds.length === 0) return [] as Array<{ created_at: string }>;

      const params = new URLSearchParams({
        project_id: projectIds.length === 1 ? `eq.${projectIds[0]}` : `in.(${projectIds.join(",")})`,
        action: "eq.upload",
        resource: "eq.image",
        created_at: `gte.${since.toISOString()}`,
        select: "created_at",
        order: "created_at.asc",
      });
      return fetchAllRows<{ created_at: string }>(`/activity_logs?${params.toString()}`);
    },

    // ── API Keys ────────────────────────────────────────────────────────────
    async getApiKeys(projectId: string) {
      const r = await request(`/api_keys?project_id=eq.${projectId}&order=created_at.desc`);
      return r.json() as Promise<any[]>;
    },
    async createApiKey(data: Record<string, unknown>) {
      const r = await request("/api_keys", "POST", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async revokeApiKey(id: string, projectId: string) {
      await request(`/api_keys?id=eq.${id}&project_id=eq.${projectId}`, "DELETE");
    },
    async getApiKeyByHash(keyHash: string) {
      const r = await request(`/api_keys?key_hash=eq.${encodeURIComponent(keyHash)}&limit=1`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async touchApiKey(id: string) {
      await request(`/api_keys?id=eq.${encodeURIComponent(id)}`, "PATCH", {
        last_used_at: new Date().toISOString(),
      });
    },
    /** Records one authenticated request so the dashboard can count usage. */
    async logApiRequest(data: {
      user_id: string;
      project_id: string;
      api_key_id: string;
      method: string;
      path: string;
      status?: number | null;
    }) {
      const r = await request("/api_requests", "POST", data, { Prefer: "return=minimal" });
      if (!r.ok) throw new Error(`API request log write failed: HTTP ${r.status}`);
    },
    /** Total requests served by one API key (exact count, no rows transferred). */
    async countApiRequests(apiKeyId: string) {
      const r = await request(
        `/api_requests?api_key_id=eq.${encodeURIComponent(apiKeyId)}&select=id`,
        "HEAD",
        undefined,
        { Prefer: "count=exact", Range: "0-0" },
      );
      if (!r.ok) return 0;
      const total = Number((r.headers.get("content-range") ?? "").split("/")[1]);
      return Number.isFinite(total) ? total : 0;
    },
    async getApiRequests(apiKeyId: string, limit = 50) {
      const r = await request(
        `/api_requests?api_key_id=eq.${encodeURIComponent(apiKeyId)}&order=created_at.desc&limit=${limit}`,
      );
      if (!r.ok) throw new Error(`API request log lookup failed: HTTP ${r.status}`);
      return r.json() as Promise<any[]>;
    },

    // ── Personal Tokens ─────────────────────────────────────────────────────
    async getPersonalTokens(organizationId: string) {
      const r = await request(
        `/personal_tokens?organization_id=eq.${encodeURIComponent(organizationId)}&order=created_at.desc`,
      );
      return r.json() as Promise<any[]>;
    },
    async createPersonalToken(data: Record<string, unknown>) {
      const r = await request("/personal_tokens", "POST", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async revokePersonalToken(id: string, organizationId: string) {
      await request(
        `/personal_tokens?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}`,
        "PATCH",
        { revoked_at: new Date().toISOString() },
      );
    },
    async getPersonalTokenByHash(tokenHash: string) {
      const r = await request(`/personal_tokens?token_hash=eq.${encodeURIComponent(tokenHash)}&limit=1`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async touchPersonalToken(id: string) {
      await request(`/personal_tokens?id=eq.${encodeURIComponent(id)}`, "PATCH", {
        last_used_at: new Date().toISOString(),
      });
    },

    // ── Webhooks ────────────────────────────────────────────────────────────
    async getWebhooks(projectId: string) {
      const r = await request(`/webhooks?project_id=eq.${projectId}&order=created_at.desc`);
      return r.json() as Promise<any[]>;
    },
    async createWebhook(data: Record<string, unknown>) {
      const r = await request("/webhooks", "POST", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async updateWebhook(id: string, projectId: string, data: Record<string, unknown>) {
      const r = await request(`/webhooks?id=eq.${id}&project_id=eq.${projectId}`, "PATCH", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async deleteWebhook(id: string, projectId: string) {
      await request(`/webhooks?id=eq.${id}&project_id=eq.${projectId}`, "DELETE");
    },

    // ── Domains and hostnames ────────────────────────────────────────────────
    async getDomains(userId: string) {
      const r = await request(`/domains?user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc`);
      return r.json() as Promise<any[]>;
    },
    async getDomain(id: string, userId: string) {
      const r = await request(`/domains?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}&limit=1`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    /** A domain by id alone, for a container every member of the tenant reads. */
    async getDomainById(id: string) {
      const r = await request(`/domains?id=eq.${encodeURIComponent(id)}&limit=1`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async createDomain(data: Record<string, unknown>) {
      const r = await request("/domains", "POST", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async updateDomain(id: string, userId: string, data: Record<string, unknown>) {
      const r = await request(`/domains?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}`, "PATCH", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async deleteDomain(id: string, userId: string) {
      await request(`/domains?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}`, "DELETE");
    },
    async getDomainRegistrationOrders(userId: string) {
      const r = await request(`/domain_registration_orders?user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc&limit=100`);
      if (!r.ok) throw new Error(`Domain registration order lookup failed: HTTP ${r.status}`);
      return r.json() as Promise<any[]>;
    },
    async getActiveDomainRegistrationOrdersByHostname(hostname: string) {
      const r = await request(
        `/domain_registration_orders?hostname=eq.${encodeURIComponent(hostname)}&status=in.(creating_checkout,pending_payment,paid,registering,processing,manual_review,registered)&order=created_at.desc&limit=1`,
      );
      if (!r.ok) throw new Error(`Domain registration order lookup failed: HTTP ${r.status}`);
      return r.json() as Promise<any[]>;
    },
    async getDomainRegistrationOrdersByCheckoutGroup(groupId: string, userId: string) {
      const r = await request(
        `/domain_registration_orders?checkout_group_id=eq.${encodeURIComponent(groupId)}&user_id=eq.${encodeURIComponent(userId)}&order=created_at.asc&limit=50`,
      );
      if (!r.ok) throw new Error(`Domain registration order lookup failed: HTTP ${r.status}`);
      return r.json() as Promise<any[]>;
    },
    async getActiveDomainRegistrationOrdersByPrefix(prefix: string) {
      const filters = new URLSearchParams({
        select: "hostname,status",
        hostname: `like.${prefix}.%`,
        status: "in.(creating_checkout,pending_payment,paid,registering,processing,manual_review,registered)",
        order: "created_at.desc",
        limit: "100",
      });
      const r = await request(`/domain_registration_orders?${filters.toString()}`);
      if (!r.ok) throw new Error(`Domain registration order lookup failed: HTTP ${r.status}`);
      return r.json() as Promise<any[]>;
    },
    async getDomainRegistrationOrder(id: string, userId: string) {
      const r = await request(`/domain_registration_orders?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}&limit=1`);
      if (!r.ok) throw new Error(`Domain registration order lookup failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async createDomainRegistrationOrder(data: Record<string, unknown>) {
      const r = await request("/domain_registration_orders", "POST", data, { Prefer: "return=representation" });
      if (!r.ok) throw new Error(`Domain registration order could not be created: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async updateDomainRegistrationOrder(
      id: string,
      userId: string,
      data: Record<string, unknown>,
      expectedStatus?: string,
    ) {
      const statusFilter = expectedStatus ? `&status=eq.${encodeURIComponent(expectedStatus)}` : "";
      const r = await request(
        `/domain_registration_orders?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}${statusFilter}`,
        "PATCH",
        { ...data, updated_at: new Date().toISOString() },
        { Prefer: "return=representation" },
      );
      if (!r.ok) throw new Error(`Domain registration order could not be updated: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async listPendingPaymentOrdersBefore(before: string, limit = 500) {
      const query = new URLSearchParams({
        status: "eq.pending_payment",
        created_at: `lte.${before}`,
        select: "id,user_id,hostname,status,checkout_group_id,whop_checkout_configuration_id,whop_plan_id,whop_purchase_url,currency,retail_price,created_at",
        order: "created_at.asc",
        limit: String(limit),
      });
      const r = await request(`/domain_registration_orders?${query.toString()}`);
      if (!r.ok) throw new Error(`Domain reservation lookup failed: HTTP ${r.status}`);
      return r.json() as Promise<any[]>;
    },
    async listRegisteredOrdersExpiringBetween(from: string, through: string) {
      const query = new URLSearchParams({
        status: "eq.registered",
        and: `(registration_expires_at.gte.${from},registration_expires_at.lte.${through})`,
        select: "id,user_id,hostname,registration_years,registration_expires_at",
        order: "registration_expires_at.asc",
        limit: "1000",
      });
      const r = await request(`/domain_registration_orders?${query.toString()}`);
      if (!r.ok) throw new Error(`Domain expiration lookup failed: HTTP ${r.status}`);
      return r.json() as Promise<any[]>;
    },

    // ── Transactional email outbox ──────────────────────────────────────────
    async enqueueEmailOutbox(data: Record<string, unknown>) {
      const r = await request(
        "/email_outbox?on_conflict=event_key",
        "POST",
        data,
        { Prefer: "resolution=ignore-duplicates,return=representation" },
      );
      if (!r.ok) throw new Error(`Transactional email could not be queued: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async listDueEmailOutbox(now: string, limit = 20) {
      const query = new URLSearchParams({
        status: "eq.pending",
        available_at: `lte.${now}`,
        order: "available_at.asc,created_at.asc",
        limit: String(limit),
      });
      const r = await request(`/email_outbox?${query.toString()}`);
      if (!r.ok) throw new Error(`Transactional email queue lookup failed: HTTP ${r.status}`);
      return r.json() as Promise<any[]>;
    },
    async claimEmailOutbox(id: string, attempts: number, now: string) {
      const r = await request(
        `/email_outbox?id=eq.${encodeURIComponent(id)}&status=eq.pending&available_at=lte.${encodeURIComponent(now)}`,
        "PATCH",
        { status: "processing", attempts: attempts + 1, last_attempt_at: now, updated_at: now },
        { Prefer: "return=representation" },
      );
      if (!r.ok) throw new Error(`Transactional email could not be claimed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async markEmailOutboxSent(id: string, now: string) {
      const r = await request(
        `/email_outbox?id=eq.${encodeURIComponent(id)}&status=eq.processing`,
        "PATCH",
        { status: "sent", sent_at: now, updated_at: now, last_error: null },
        { Prefer: "return=representation" },
      );
      if (!r.ok) throw new Error(`Transactional email completion could not be saved: HTTP ${r.status}`);
    },
    async retryEmailOutbox(id: string, availableAt: string, errorCode: string, now: string) {
      const r = await request(
        `/email_outbox?id=eq.${encodeURIComponent(id)}&status=eq.processing`,
        "PATCH",
        { status: "pending", available_at: availableAt, last_error: errorCode, updated_at: now },
        { Prefer: "return=representation" },
      );
      if (!r.ok) throw new Error(`Transactional email retry could not be scheduled: HTTP ${r.status}`);
    },
    async failEmailOutbox(id: string, errorCode: string, now: string) {
      const r = await request(
        `/email_outbox?id=eq.${encodeURIComponent(id)}&status=eq.processing`,
        "PATCH",
        { status: "failed", last_error: errorCode, updated_at: now },
        { Prefer: "return=representation" },
      );
      if (!r.ok) throw new Error(`Transactional email failure could not be recorded: HTTP ${r.status}`);
    },
    async recoverStaleEmailOutbox(staleBefore: string, now: string) {
      const r = await request(
        `/email_outbox?status=eq.processing&updated_at=lt.${encodeURIComponent(staleBefore)}`,
        "PATCH",
        { status: "pending", available_at: now, updated_at: now, last_error: "stale_claim_recovered" },
        { Prefer: "return=representation" },
      );
      if (!r.ok) throw new Error(`Stale transactional emails could not be recovered: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows.length;
    },
    async getBillingSubscription(organizationId: string) {
      const r = await request(`/billing_subscriptions?organization_id=eq.${encodeURIComponent(organizationId)}&limit=1`);
      if (!r.ok) throw new Error(`Billing subscription lookup failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async upsertBillingSubscription(data: Record<string, unknown>) {
      const r = await request(
        "/billing_subscriptions?on_conflict=organization_id",
        "POST",
        data,
        { Prefer: "resolution=merge-duplicates,return=representation" },
      );
      if (!r.ok) throw new Error(`Billing subscription could not be saved: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    // ── Hosting plan subscription (sold separately from the cloud plans) ────
    async getHostingSubscription(userId: string) {
      const r = await request(`/hosting_subscriptions?user_id=eq.${encodeURIComponent(userId)}&limit=1`);
      if (!r.ok) throw new Error(`Hosting subscription lookup failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async upsertHostingSubscription(data: Record<string, unknown>) {
      const r = await request(
        "/hosting_subscriptions?on_conflict=user_id",
        "POST",
        data,
        { Prefer: "resolution=merge-duplicates,return=representation" },
      );
      if (!r.ok) throw new Error(`Hosting subscription could not be saved: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    /** Custom domains connected under every site a person owns. */
    async countHostingDomainsForUser(userId: string) {
      const r = await request(
        `/hosting_domains?user_id=eq.${encodeURIComponent(userId)}&select=id`,
        "GET",
        undefined,
        { Prefer: "count=exact", Range: "0-0" },
      );
      if (!r.ok) throw new Error(`Hosting domain count failed: HTTP ${r.status}`);
      const total = Number((r.headers.get("content-range") ?? "").split("/")[1]);
      return Number.isFinite(total) ? total : 0;
    },
    /** Build operations a person started since a point in time, for the monthly build allowance. */
    async countHostingDeploymentsForUserSince(userId: string, since: string) {
      const r = await request(
        `/hosting_deployments?user_id=eq.${encodeURIComponent(userId)}&created_at=gte.${encodeURIComponent(since)}&select=id`,
        "GET",
        undefined,
        { Prefer: "count=exact", Range: "0-0" },
      );
      if (!r.ok) throw new Error(`Hosting build count failed: HTTP ${r.status}`);
      const total = Number((r.headers.get("content-range") ?? "").split("/")[1]);
      return Number.isFinite(total) ? total : 0;
    },
    // ── AfuChat plans (read-only, public schema) ────────────────────────────
    // One AfuChat subscription covers every Afu product, so AfuCloud reads the
    // plan catalog and the user's active plan instead of selling its own.
    async getAfuchatPlans() {
      const r = await request(
        "/subscription_plans?select=id,name,description,acoin_price,duration_days,features,tier&is_active=eq.true&order=acoin_price.asc",
        "GET",
        undefined,
        undefined,
        "public",
      );
      if (!r.ok) throw new Error(`AfuChat plans lookup failed: HTTP ${r.status}`);
      return await r.json() as any[];
    },
    async getAfuchatSubscriptions(userId: string) {
      const now = encodeURIComponent(new Date().toISOString());
      const r = await request(
        `/user_subscriptions?user_id=eq.${encodeURIComponent(userId)}&is_active=eq.true&expires_at=gt.${now}&select=plan_id,started_at,expires_at&order=expires_at.desc`,
        "GET",
        undefined,
        undefined,
        "public",
      );
      if (!r.ok) throw new Error(`AfuChat subscription lookup failed: HTTP ${r.status}`);
      return await r.json() as any[];
    },
    /**
     * Grants the AfuChat plan that an AfuCloud subscription includes. AfuChat
     * reads its own public.user_subscriptions rows, so a paid AfuCloud plan has
     * to appear there. Idempotent: an already-active row for that plan is kept.
     */
    async grantAfuchatSubscription(userId: string, planId: string, expiresAt: string) {
      const now = encodeURIComponent(new Date().toISOString());
      const existing = await request(
        `/user_subscriptions?user_id=eq.${encodeURIComponent(userId)}&plan_id=eq.${encodeURIComponent(planId)}&is_active=eq.true&expires_at=gt.${now}&select=id&limit=1`,
        "GET",
        undefined,
        undefined,
        "public",
      );
      if (!existing.ok) throw new Error(`AfuChat subscription lookup failed: HTTP ${existing.status}`);
      const rows = await existing.json() as any[];
      if (rows.length > 0) return false;

      const created = await request(
        "/user_subscriptions",
        "POST",
        {
          user_id: userId,
          plan_id: planId,
          started_at: new Date().toISOString(),
          expires_at: expiresAt,
          is_active: true,
          acoin_paid: 0,
        },
        { Prefer: "return=representation" },
        "public",
      );
      if (!created.ok) throw new Error(`AfuChat subscription could not be granted: HTTP ${created.status}`);
      return true;
    },
    async getApiKeyCountForOrganization(organizationId: string) {
      const projects = await fetchAllRows<{ id: string }>(
        `/projects?organization_id=eq.${encodeURIComponent(organizationId)}&select=id`,
      );
      if (projects.length === 0) return 0;
      const projectIds = projects.map(project => project.id).join(",");
      const params = new URLSearchParams({
        project_id: `in.(${projectIds})`,
        select: "id",
      });
      const keys = await fetchAllRows<{ id: string }>(`/api_keys?${params.toString()}`);
      return keys.length;
    },
    async getHostnames(domainId: string, userId: string) {
      const r = await request(`/hostnames?domain_id=eq.${encodeURIComponent(domainId)}&user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc`);
      return r.json() as Promise<any[]>;
    },
    async getHostname(id: string, domainId: string, userId: string) {
      const r = await request(`/hostnames?id=eq.${encodeURIComponent(id)}&domain_id=eq.${encodeURIComponent(domainId)}&user_id=eq.${encodeURIComponent(userId)}&limit=1`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async getHostnamesForCdn(userId: string, id?: string) {
      const idFilter = id ? `&id=eq.${encodeURIComponent(id)}` : "";
      const r = await request(`/hostnames?user_id=eq.${encodeURIComponent(userId)}${idFilter}&service=eq.cdn&limit=1`);
      return r.json() as Promise<any[]>;
    },
    /** A CDN hostname by id alone, for a container every member of the tenant reads. */
    async getCdnHostnameById(id: string) {
      const r = await request(`/hostnames?id=eq.${encodeURIComponent(id)}&service=eq.cdn&limit=1`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async createHostname(data: Record<string, unknown>) {
      const r = await request("/hostnames", "POST", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async updateHostname(id: string, userId: string, data: Record<string, unknown>) {
      const r = await request(`/hostnames?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}`, "PATCH", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async deleteHostname(id: string, domainId: string, userId: string) {
      await request(`/hostnames?id=eq.${encodeURIComponent(id)}&domain_id=eq.${encodeURIComponent(domainId)}&user_id=eq.${encodeURIComponent(userId)}`, "DELETE");
    },

    // ── Cloudflare OAuth connections ─────────────────────────────────────────
    // Personal connections are the rows with no organization. The unique index
    // covering them is partial (`WHERE organization_id IS NULL`), which
    // PostgreSQL cannot target with ON CONFLICT (user_id), so replacing the row
    // is a delete followed by an insert.
    async getCloudflareConnection(userId: string) {
      const r = await request(
        `/cloudflare_connections?user_id=eq.${encodeURIComponent(userId)}&organization_id=is.null&limit=1`,
      );
      if (!r.ok) throw new Error(`Cloudflare connection lookup failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async upsertCloudflareConnection(data: Record<string, unknown>) {
      const userId = String(data.user_id ?? "");
      if (!userId) throw new Error("A user is required for a personal Cloudflare connection.");
      const removed = await request(
        `/cloudflare_connections?user_id=eq.${encodeURIComponent(userId)}&organization_id=is.null`,
        "DELETE",
      );
      if (!removed.ok) throw new Error(`Cloudflare connection reset failed: HTTP ${removed.status}`);
      const r = await request("/cloudflare_connections", "POST", data, { Prefer: "return=representation" });
      if (!r.ok) throw new Error(`Cloudflare connection save failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async updateCloudflareConnection(userId: string, data: Record<string, unknown>) {
      const r = await request(
        `/cloudflare_connections?user_id=eq.${encodeURIComponent(userId)}&organization_id=is.null`,
        "PATCH",
        data,
        { Prefer: "return=representation" },
      );
      if (!r.ok) throw new Error(`Cloudflare connection update failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async deleteCloudflareConnection(userId: string) {
      const r = await request(
        `/cloudflare_connections?user_id=eq.${encodeURIComponent(userId)}&organization_id=is.null`,
        "DELETE",
      );
      if (!r.ok) throw new Error(`Cloudflare connection removal failed: HTTP ${r.status}`);
    },
    async getOrganizationCloudflareConnection(organizationId: string) {
      const r = await request(`/cloudflare_connections?organization_id=eq.${encodeURIComponent(organizationId)}&limit=1`);
      if (!r.ok) throw new Error(`Cloudflare connection lookup failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async saveOrganizationCloudflareConnection(data: Record<string, unknown>) {
      const organizationId = String(data.organization_id ?? "");
      if (!organizationId) throw new Error("An organization is required for a tenant Cloudflare connection.");
      await request(`/cloudflare_connections?organization_id=eq.${encodeURIComponent(organizationId)}`, "DELETE");
      const r = await request("/cloudflare_connections", "POST", data, { Prefer: "return=representation" });
      if (!r.ok) throw new Error(`Cloudflare connection save failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async updateOrganizationCloudflareConnection(organizationId: string, data: Record<string, unknown>) {
      const r = await request(
        `/cloudflare_connections?organization_id=eq.${encodeURIComponent(organizationId)}`,
        "PATCH",
        data,
        { Prefer: "return=representation" },
      );
      if (!r.ok) throw new Error(`Cloudflare connection update failed: HTTP ${r.status}`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async deleteOrganizationCloudflareConnection(organizationId: string) {
      const r = await request(`/cloudflare_connections?organization_id=eq.${encodeURIComponent(organizationId)}`, "DELETE");
      if (!r.ok) throw new Error(`Cloudflare connection removal failed: HTTP ${r.status}`);
    },
    /** Connections whose access token expires at or before the cutoff, so a
     *  scheduled job can renew them before they lapse. */
    async listCloudflareConnectionsDue(cutoffIso: string) {
      const r = await request(
        `/cloudflare_connections?access_expires_at=lte.${encodeURIComponent(cutoffIso)}` +
        "&select=user_id,organization_id,encrypted_refresh_token,access_expires_at&limit=200",
      );
      return checkedRows<{
        user_id: string | null;
        organization_id: string | null;
        encrypted_refresh_token: string | null;
        access_expires_at: string;
      }>(r, "Cloudflare connection sweep");
    },

    // ── Storage containers and objects ────────────────────────────────────────
    async getStorageContainers(organizationId: string) {
      const r = await request(
        `/storage_containers?organization_id=eq.${encodeURIComponent(organizationId)}&order=created_at.desc`,
      );
      return r.json() as Promise<any[]>;
    },
    async getStorageContainer(id: string, organizationId: string) {
      const r = await request(
        `/storage_containers?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}&limit=1`,
      );
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async createStorageContainer(data: Record<string, unknown>) {
      const r = await request("/storage_containers", "POST", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async updateStorageContainer(id: string, organizationId: string, data: Record<string, unknown>) {
      const r = await request(`/storage_containers?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}`, "PATCH", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async deleteStorageContainer(id: string, organizationId: string) {
      await request(`/storage_containers?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}`, "DELETE");
    },
    // Objects belong to their container, which already carries the tenant, so
    // every member of the organization reads the same files.
    async getStorageObjects(containerId: string, prefix = "") {
      const filters = [
        `container_id=eq.${encodeURIComponent(containerId)}`,
        "order=is_folder.asc,name.asc",
      ];
      if (prefix) filters.push(`object_key=like.${encodeURIComponent(`${prefix.replace(/\/+$/, "")}/*`)}`);
      const r = await request(`/storage_objects?${filters.join("&")}`);
      return r.json() as Promise<any[]>;
    },
    async getStorageObject(id: string, containerId: string) {
      const r = await request(`/storage_objects?id=eq.${encodeURIComponent(id)}&container_id=eq.${encodeURIComponent(containerId)}&limit=1`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async getStorageObjectByKey(objectKey: string, containerId: string) {
      const r = await request(`/storage_objects?object_key=eq.${encodeURIComponent(objectKey)}&container_id=eq.${encodeURIComponent(containerId)}&limit=1`);
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async createStorageObject(data: Record<string, unknown>) {
      const r = await request("/storage_objects", "POST", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0];
    },
    async updateStorageObject(id: string, containerId: string, data: Record<string, unknown>) {
      const r = await request(`/storage_objects?id=eq.${encodeURIComponent(id)}&container_id=eq.${encodeURIComponent(containerId)}`, "PATCH", data, { Prefer: "return=representation" });
      const rows = await r.json() as any[];
      return rows[0] ?? null;
    },
    async deleteStorageObject(id: string, containerId: string) {
      await request(`/storage_objects?id=eq.${encodeURIComponent(id)}&container_id=eq.${encodeURIComponent(containerId)}`, "DELETE");
    },

    // ── Organizations (tenants) ──────────────────────────────────────────────
    /** The account whose subscription pays for an organization. */
    async getOrganizationBillingUserId(organizationId: string) {
      const r = await request(
        `/organizations?id=eq.${encodeURIComponent(organizationId)}&select=created_by&limit=1`,
      );
      if (!r.ok) throw new Error(`Organization lookup failed: HTTP ${r.status}`);
      const rows = await r.json() as Array<{ created_by?: string }>;
      return rows[0]?.created_by ?? null;
    },
    async getOrganizationMemberships(userId: string) {
      const params = new URLSearchParams({
        user_id: `eq.${userId}`,
        select: "organization_id,role,permissions,created_at,organizations(id,name,slug,created_at)",
        order: "created_at.asc",
      });
      const r = await request(`/organization_members?${params}`);
      return checkedRows<any>(r, "Organization membership lookup");
    },
    async getOrganizationMembership(organizationId: string, userId: string) {
      const r = await request(`/organization_members?organization_id=eq.${encodeURIComponent(organizationId)}&user_id=eq.${encodeURIComponent(userId)}&limit=1`);
      return (await checkedRows<any>(r, "Organization membership lookup"))[0] ?? null;
    },
    async getDefaultOrganizationMembership(userId: string) {
      const r = await request(`/organization_members?user_id=eq.${encodeURIComponent(userId)}&order=created_at.asc&limit=1`);
      return (await checkedRows<any>(r, "Organization membership lookup"))[0] ?? null;
    },
    async getOrganizationMembers(organizationId: string) {
      const r = await request(`/organization_members?organization_id=eq.${encodeURIComponent(organizationId)}&order=created_at.asc`);
      return checkedRows<any>(r, "Organization member lookup");
    },
    async createOrganization(data: Record<string, unknown>) {
      const r = await request("/organizations", "POST", data, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "Organization save"))[0] ?? null;
    },
    async updateOrganization(id: string, data: Record<string, unknown>) {
      const r = await request(`/organizations?id=eq.${encodeURIComponent(id)}`, "PATCH", data, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "Organization update"))[0] ?? null;
    },
    async addOrganizationMember(data: Record<string, unknown>) {
      const r = await request("/organization_members", "POST", data, {
        Prefer: "resolution=ignore-duplicates,return=representation",
      });
      return (await checkedRows<any>(r, "Organization member save"))[0] ?? null;
    },
    async updateOrganizationMemberRole(organizationId: string, userId: string, role: string) {
      const r = await request(
        `/organization_members?organization_id=eq.${encodeURIComponent(organizationId)}&user_id=eq.${encodeURIComponent(userId)}`,
        "PATCH",
        { role },
        { Prefer: "return=representation" },
      );
      return (await checkedRows<any>(r, "Organization member update"))[0] ?? null;
    },
    async updateOrganizationMemberPermissions(organizationId: string, userId: string, permissions: string[]) {
      const r = await request(
        `/organization_members?organization_id=eq.${encodeURIComponent(organizationId)}&user_id=eq.${encodeURIComponent(userId)}`,
        "PATCH",
        { permissions },
        { Prefer: "return=representation" },
      );
      return (await checkedRows<any>(r, "Organization member update"))[0] ?? null;
    },
    async deleteOrganizationMember(organizationId: string, userId: string) {
      const r = await request(
        `/organization_members?organization_id=eq.${encodeURIComponent(organizationId)}&user_id=eq.${encodeURIComponent(userId)}`,
        "DELETE",
      );
      if (!r.ok) throw new Error(`Organization member removal failed: HTTP ${r.status}`);
    },
    async getProfilesByUserIds(userIds: string[]) {
      if (userIds.length === 0) return [];
      const list = userIds.map(id => encodeURIComponent(id)).join(",");
      const r = await request(
        `/profiles?user_id=in.(${list})&select=user_id,email,full_name,name`,
        "GET",
        undefined,
        undefined,
        "accounts",
      );
      if (!r.ok) throw new Error(`Profile lookup failed: HTTP ${r.status}`);
      return r.json() as Promise<any[]>;
    },

    // ── Application hosting ──────────────────────────────────────────────────
    async getGithubInstallations(organizationId: string) {
      const r = await request(`/github_installations?organization_id=eq.${encodeURIComponent(organizationId)}&active=eq.true&order=created_at.desc`);
      return checkedRows<any>(r, "GitHub installation lookup");
    },
    async getGithubInstallation(id: string, organizationId: string) {
      const r = await request(`/github_installations?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}&active=eq.true&limit=1`);
      return (await checkedRows<any>(r, "GitHub installation lookup"))[0] ?? null;
    },
    async getGithubInstallationByInstallationId(installationId: string, organizationId: string) {
      const r = await request(
        `/github_installations?installation_id=eq.${encodeURIComponent(installationId)}&organization_id=eq.${encodeURIComponent(organizationId)}&limit=1`,
      );
      return (await checkedRows<any>(r, "GitHub installation lookup"))[0] ?? null;
    },
    // The same installation can be linked by several organizations, so a
    // webhook delivery has to act on every organization's row.
    async getGithubInstallationRowsByInstallationId(installationId: string) {
      const r = await request(`/github_installations?installation_id=eq.${encodeURIComponent(installationId)}&order=created_at.asc`);
      return checkedRows<any>(r, "GitHub installation lookup");
    },
    async createGithubInstallation(data: Record<string, unknown>) {
      const r = await request("/github_installations", "POST", data, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "GitHub installation save"))[0] ?? null;
    },
    async updateGithubInstallation(id: string, data: Record<string, unknown>) {
      const r = await request(`/github_installations?id=eq.${encodeURIComponent(id)}`, "PATCH", data, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "GitHub installation update"))[0] ?? null;
    },
    async createHostingOAuthState(data: Record<string, unknown>) {
      const r = await request("/hosting_oauth_states", "POST", data);
      if (!r.ok) throw new Error(`Hosting authorization state save failed: HTTP ${r.status}`);
    },
    async consumeHostingOAuthState(stateHash: string) {
      const params = new URLSearchParams({
        state_hash: `eq.${stateHash}`,
        consumed_at: "is.null",
        expires_at: `gt.${new Date().toISOString()}`,
      });
      const r = await request(`/hosting_oauth_states?${params}`, "PATCH", {
        consumed_at: new Date().toISOString(),
      }, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "Hosting authorization state"))[0] ?? null;
    },
    async clearHostingOAuthStateToken(stateHash: string) {
      const r = await request(`/hosting_oauth_states?state_hash=eq.${encodeURIComponent(stateHash)}`, "PATCH", {
        github_access_token_encrypted: null,
      });
      if (!r.ok) throw new Error(`Hosting authorization state cleanup failed: HTTP ${r.status}`);
    },
    async getHostingProjects(organizationId: string) {
      const r = await request(`/hosting_projects?organization_id=eq.${encodeURIComponent(organizationId)}&order=created_at.desc`);
      return checkedRows<any>(r, "Hosting project lookup");
    },
    /** Custom domains connected under the sites of one organization. */
    async countHostingDomainsForOrganization(organizationId: string) {
      const r = await request(
        `/hosting_domains?organization_id=eq.${encodeURIComponent(organizationId)}&select=id`,
        "GET",
        undefined,
        { Prefer: "count=exact", Range: "0-0" },
      );
      if (!r.ok) throw new Error(`Hosting domain count failed: HTTP ${r.status}`);
      const total = Number((r.headers.get("content-range") ?? "").split("/")[1]);
      return Number.isFinite(total) ? total : 0;
    },
    /** Build operations in one organization since a point in time. */
    async countHostingDeploymentsForOrganizationSince(organizationId: string, since: string) {
      const r = await request(
        `/hosting_deployments?organization_id=eq.${encodeURIComponent(organizationId)}&created_at=gte.${encodeURIComponent(since)}&select=id`,
        "GET",
        undefined,
        { Prefer: "count=exact", Range: "0-0" },
      );
      if (!r.ok) throw new Error(`Hosting build count failed: HTTP ${r.status}`);
      const total = Number((r.headers.get("content-range") ?? "").split("/")[1]);
      return Number.isFinite(total) ? total : 0;
    },
    /** Every hosted site a person created, across the organizations they belong to. */
    async getHostingSitesForUser(userId: string) {
      return fetchAllRows<{ id: string; user_id: string; organization_id: string; created_at: string | null; paused_at: string | null; serving_paused_at: string | null }>(
        `/hosting_projects?select=id,user_id,organization_id,created_at,paused_at,serving_paused_at&user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc`,
      );
    },
    async getHostingSitesForPlanSweep() {
      return fetchAllRows<{
        id: string;
        user_id: string;
        organization_id: string;
        created_at: string | null;
        paused_at: string | null;
      }>("/hosting_projects?select=id,user_id,organization_id,created_at,paused_at&order=created_at.desc");
    },
    async updateHostingSitePause(id: string, userId: string, data: Record<string, unknown>) {
      const r = await request(
        `/hosting_projects?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(userId)}`,
        "PATCH",
        data,
        { Prefer: "return=representation" },
      );
      return (await checkedRows<any>(r, "Hosting site pause update"))[0] ?? null;
    },
    async getHostingProject(id: string, organizationId: string) {
      const r = await request(`/hosting_projects?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}&limit=1`);
      return (await checkedRows<any>(r, "Hosting project lookup"))[0] ?? null;
    },
    /** Addresses already taken, so a new site never reuses one. */
    async listHostingPlatformHostnames() {
      const r = await request("/hosting_projects?select=platform_hostname");
      return (await checkedRows<any>(r, "Hosting address lookup"))
        .map((row: any) => (typeof row.platform_hostname === "string" ? row.platform_hostname.toLowerCase() : ""))
        .filter(Boolean);
    },
    async getHostingProjectByRepository(organizationId: string, repositoryId: string) {
      const r = await request(`/hosting_projects?organization_id=eq.${encodeURIComponent(organizationId)}&github_repository_id=eq.${encodeURIComponent(repositoryId)}&limit=1`);
      return (await checkedRows<any>(r, "Hosting repository lookup"))[0] ?? null;
    },
    async createHostingProject(data: Record<string, unknown>) {
      const r = await request("/hosting_projects", "POST", data, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "Hosting project save"))[0] ?? null;
    },
    async updateHostingProject(id: string, organizationId: string, data: Record<string, unknown>) {
      const r = await request(`/hosting_projects?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}`, "PATCH", data, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "Hosting project update"))[0] ?? null;
    },
    async deleteHostingProject(id: string, organizationId: string) {
      const r = await request(`/hosting_projects?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}`, "DELETE");
      if (!r.ok) throw new Error(`Hosting project removal failed: HTTP ${r.status}`);
    },
    async getHostingDeployments(projectId: string, organizationId: string) {
      const r = await request(`/hosting_deployments?project_id=eq.${encodeURIComponent(projectId)}&organization_id=eq.${encodeURIComponent(organizationId)}&order=created_at.desc&limit=100`);
      return checkedRows<any>(r, "Hosting deployment lookup");
    },
    async getHostingDeployment(id: string, organizationId: string) {
      const r = await request(`/hosting_deployments?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}&limit=1`);
      return (await checkedRows<any>(r, "Hosting deployment lookup"))[0] ?? null;
    },
    async getHostingDeploymentBySourceDelivery(projectId: string, deliveryId: string) {
      const r = await request(`/hosting_deployments?project_id=eq.${encodeURIComponent(projectId)}&source_delivery_id=eq.${encodeURIComponent(deliveryId)}&limit=1`);
      return (await checkedRows<any>(r, "Hosting deployment lookup"))[0] ?? null;
    },
    async getActiveHostingDeployments(limit = 100) {
      const r = await request(`/hosting_deployments?status=in.${encodeURIComponent("(queued,running,deploying)")}&order=created_at.asc&limit=${Math.min(200, Math.max(1, limit))}`);
      return checkedRows<any>(r, "Active hosting deployment lookup");
    },
    async createHostingDeployment(data: Record<string, unknown>) {
      const r = await request("/hosting_deployments", "POST", data, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "Hosting deployment save"))[0] ?? null;
    },
    async updateHostingDeployment(id: string, organizationId: string, data: Record<string, unknown>) {
      const r = await request(`/hosting_deployments?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}`, "PATCH", data, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "Hosting deployment update"))[0] ?? null;
    },
    async updateHostingDeploymentByLease(id: string, leaseTokenHash: string, data: Record<string, unknown>) {
      const r = await request(`/hosting_deployments?id=eq.${encodeURIComponent(id)}&status=eq.running&lease_token_hash=eq.${encodeURIComponent(leaseTokenHash)}`, "PATCH", data, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "Hosting deployment lease update"))[0] ?? null;
    },
    async claimHostingDeployment(leaseTokenHash: string) {
      const r = await request("/rpc/claim_hosting_deployment", "POST", { p_lease_token_hash: leaseTokenHash });
      return (await checkedRows<any>(r, "Hosting deployment claim"))[0] ?? null;
    },
    async claimHostingDeploymentById(id: string, leaseTokenHash: string) {
      const r = await request("/rpc/claim_hosting_deployment_by_id", "POST", {
        p_deployment_id: id,
        p_lease_token_hash: leaseTokenHash,
      });
      return (await checkedRows<any>(r, "Hosting deployment claim"))[0] ?? null;
    },
    async recoverStaleHostingDeployments() {
      const r = await request("/rpc/recover_stale_hosting_deployments", "POST", {});
      if (!r.ok) throw new Error(`Stale hosting deployment recovery failed: HTTP ${r.status}`);
      return r.json() as Promise<number>;
    },
    async getHostingDeploymentLogs(deploymentId: string) {
      const r = await request(`/hosting_deployment_logs?deployment_id=eq.${encodeURIComponent(deploymentId)}&order=sequence.asc&limit=500`);
      return checkedRows<any>(r, "Hosting deployment log lookup");
    },
    async insertHostingDeploymentLogs(rows: Array<Record<string, unknown>>) {
      if (!rows.length) return;
      const r = await request("/hosting_deployment_logs?on_conflict=deployment_id,sequence", "POST", rows, {
        Prefer: "resolution=ignore-duplicates,return=minimal",
      });
      if (!r.ok) throw new Error(`Hosting deployment log save failed: HTTP ${r.status}`);
    },
    async getHostingEnvironmentVariables(projectId: string, organizationId: string, environment?: string) {
      const params = new URLSearchParams({
        project_id: `eq.${projectId}`,
        organization_id: `eq.${organizationId}`,
        order: "name.asc",
      });
      if (environment) params.set("environment", `eq.${environment}`);
      const r = await request(`/hosting_environment_variables?${params}`);
      return checkedRows<any>(r, "Hosting environment variable lookup");
    },
    async upsertHostingEnvironmentVariable(data: Record<string, unknown>) {
      const r = await request(
        "/hosting_environment_variables?on_conflict=project_id,environment,name",
        "POST",
        data,
        { Prefer: "resolution=merge-duplicates,return=representation" },
      );
      return (await checkedRows<any>(r, "Hosting environment variable save"))[0] ?? null;
    },
    async deleteHostingEnvironmentVariable(id: string, projectId: string, organizationId: string) {
      const r = await request(`/hosting_environment_variables?id=eq.${encodeURIComponent(id)}&project_id=eq.${encodeURIComponent(projectId)}&organization_id=eq.${encodeURIComponent(organizationId)}`, "DELETE");
      if (!r.ok) throw new Error(`Hosting environment variable removal failed: HTTP ${r.status}`);
    },
    async getHostingDomains(projectId: string, organizationId: string) {
      const r = await request(`/hosting_domains?project_id=eq.${encodeURIComponent(projectId)}&organization_id=eq.${encodeURIComponent(organizationId)}&order=created_at.desc`);
      return checkedRows<any>(r, "Hosting domain lookup");
    },
    async getHostingDomain(id: string, organizationId: string) {
      const r = await request(`/hosting_domains?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}&limit=1`);
      return (await checkedRows<any>(r, "Hosting domain lookup"))[0] ?? null;
    },
    async createHostingDomain(data: Record<string, unknown>) {
      const r = await request("/hosting_domains", "POST", data, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "Hosting domain save"))[0] ?? null;
    },
    async updateHostingDomain(id: string, organizationId: string, data: Record<string, unknown>) {
      const r = await request(`/hosting_domains?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}`, "PATCH", data, { Prefer: "return=representation" });
      return (await checkedRows<any>(r, "Hosting domain update"))[0] ?? null;
    },
    async deleteHostingDomain(id: string, organizationId: string) {
      const r = await request(`/hosting_domains?id=eq.${encodeURIComponent(id)}&organization_id=eq.${encodeURIComponent(organizationId)}`, "DELETE");
      if (!r.ok) throw new Error(`Hosting domain removal failed: HTTP ${r.status}`);
    },
    async claimHostingWebhookDelivery(deliveryId: string, event: string, installationId: string | null) {
      const r = await request("/rpc/claim_hosting_webhook_delivery", "POST", {
        p_delivery_id: deliveryId,
        p_event: event,
        p_installation_id: installationId,
      });
      if (!r.ok) throw new Error(`Hosting webhook claim failed: HTTP ${r.status}`);
      const result = await r.json();
      return typeof result === "boolean" ? result : false;
    },
    async updateHostingWebhookDelivery(deliveryId: string, status: string) {
      const r = await request(`/hosting_webhook_deliveries?delivery_id=eq.${encodeURIComponent(deliveryId)}`, "PATCH", {
        status,
        processed_at: status === "processing" ? null : new Date().toISOString(),
      });
      if (!r.ok) throw new Error(`Hosting webhook update failed: HTTP ${r.status}`);
    },
    async consumeHostingRateLimit(bucketKey: string, limit: number) {
      const r = await request("/rpc/consume_hosting_rate_limit", "POST", {
        p_bucket_key: bucketKey,
        p_limit: limit,
      });
      if (!r.ok) throw new Error(`Hosting rate limit check failed: HTTP ${r.status}`);
      const result = await r.json();
      return typeof result === "boolean" ? result : false;
    },

    // ── Activity Logs ───────────────────────────────────────────────────────
    async getActivity(userId: string, limit = 50, projectId?: string) {
      const projectFilter = projectId ? `&project_id=eq.${encodeURIComponent(projectId)}` : "";
      const r = await request(`/activity_logs?user_id=eq.${encodeURIComponent(userId)}${projectFilter}&order=created_at.desc&limit=${limit}`);
      return r.json() as Promise<any[]>;
    },
    async logActivity(data: {
      user_id: string;
      project_id?: string;
      action: string;
      resource: string;
      resource_id?: string;
      metadata?: unknown;
    }) {
      await request("/activity_logs", "POST", data).catch(() => {});
    },
  };
}
