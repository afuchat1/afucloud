import { Router, type IRouter } from "express";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { authUsersTable, db, emailOutboxTable, loginIpsTable, passwordResetTokensTable, profilesTable, refreshTokensTable } from "@workspace/db";
import {
  hashPassword,
  verifyPassword,
  signAccessToken,
  generateSecureToken,
  hashToken,
  refreshTokenExpiresAt,
} from "../lib/auth";
import { formatIpLocation, lookupIpLocation } from "../lib/ip-location";
import {
  DASHBOARD_ACCESS_COOKIE,
  DASHBOARD_CSRF_COOKIE,
  DASHBOARD_REFRESH_COOKIE,
  requireCsrf,
  requireDashboardSession,
  rejectDeveloperCredential,
  type AuthRequest,
} from "../middlewares/requireAuth";
import { logger } from "../lib/logger";
import { getTurnstileSiteKey, verifyTurnstileToken } from "../lib/turnstile";
import { generatePlatformUsername, normalizeUsername, usernameError } from "../lib/username";
import crypto from "crypto";

const router: IRouter = Router();
const ACCESS_COOKIE_MAX_AGE = 60 * 60 * 1000;
// 400 days is the longest lifetime browsers keep a persistent cookie, and every
// silent refresh renews it, so a returning visitor stays signed in until they
// sign out or clear their browser data.
const REFRESH_COOKIE_MAX_AGE = 400 * 24 * 60 * 60 * 1000;

function sessionCookieOptions(httpOnly: boolean, maxAge: number) {
  return {
    httpOnly,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge,
  };
}

function setDashboardCookies(
  res: Parameters<Parameters<typeof router.post>[1]>[1],
  accessToken: string,
  refreshToken: string,
): void {
  res.cookie(DASHBOARD_ACCESS_COOKIE, accessToken, sessionCookieOptions(true, ACCESS_COOKIE_MAX_AGE));
  res.cookie(DASHBOARD_REFRESH_COOKIE, refreshToken, sessionCookieOptions(true, REFRESH_COOKIE_MAX_AGE));
}

function clearDashboardCookies(res: Parameters<Parameters<typeof router.post>[1]>[1]): void {
  const options = sessionCookieOptions(true, 0);
  res.clearCookie(DASHBOARD_ACCESS_COOKIE, options);
  res.clearCookie(DASHBOARD_REFRESH_COOKIE, options);
  res.clearCookie(DASHBOARD_CSRF_COOKIE, { ...options, httpOnly: false });
}

router.get("/v1/dashboard/session/csrf", rejectDeveloperCredential, (req: AuthRequest, res): void => {
  // The token is only valid alongside the cookie set with this response, so it
  // must never be cached by the browser or an intermediate proxy.
  res.set("Cache-Control", "no-store");
  const existing = req.cookies?.[DASHBOARD_CSRF_COOKIE];
  const csrfToken = typeof existing === "string" && /^[a-f0-9]{64}$/i.test(existing)
    ? existing
    : generateSecureToken();
  res.cookie(DASHBOARD_CSRF_COOKIE, csrfToken, sessionCookieOptions(false, REFRESH_COOKIE_MAX_AGE));
  res.json({ csrfToken, turnstileSiteKey: getTurnstileSiteKey() });
});

type AuthMetadata = Record<string, unknown>;

function getAuthName(email: string, metadata: unknown): string {
  const values = metadata && typeof metadata === "object" ? metadata as AuthMetadata : {};
  const name = values.name ?? values.full_name ?? values.display_name;
  return typeof name === "string" && name.trim() ? name.trim() : email.split("@")[0];
}

type ClientAddressRequest = { ip?: string; get(name: string): string | undefined };

function normalizeIp(value: string | undefined | null): string | null {
  const ip = typeof value === "string" ? value.trim() : "";
  if (!ip) return null;
  return ip.replace(/^::ffff:/, "").slice(0, 64);
}

/** The address and device a dashboard session is created on. */
function requestDevice(req: ClientAddressRequest): { ip: string | null; userAgent: string | null } {
  return {
    ip: normalizeIp(req.ip),
    userAgent: req.get("user-agent")?.slice(0, 255) ?? null,
  };
}

/** The address and device of the session making this request, when known. */
async function currentSessionDevice(
  req: AuthRequest,
): Promise<{ ip: string | null; userAgent: string | null } | null> {
  if (!req.sessionId) return null;
  const [session] = await db.select({ ip: refreshTokensTable.ip, userAgent: refreshTokensTable.userAgent })
    .from(refreshTokensTable)
    .where(eq(refreshTokensTable.id, req.sessionId))
    .limit(1);
  return session ?? null;
}

function isCurrentSessionRow(
  row: { ip: string; userAgent: string | null },
  current: { ip: string | null; userAgent: string | null } | null,
  req: ClientAddressRequest,
): boolean {
  if (!current) return row.ip === normalizeIp(req.ip);
  return row.ip === current.ip && (row.userAgent ?? null) === (current.userAgent ?? null);
}

/**
 * Records the sign-in address in AfuCloud's own history and, the first time a
 * device is seen for an account, queues an AfuCloud security email.
 *
 * The history lives in AfuCloud's schema, so a sign-in on another Afu product
 * neither suppresses an AfuCloud alert nor triggers one on AfuCloud's behalf.
 */
async function recordAfuCloudSignIn(
  authUser: typeof authUsersTable.$inferSelect,
  profile: typeof profilesTable.$inferSelect,
  req: ClientAddressRequest,
  options: { notify: boolean },
): Promise<void> {
  const ip = normalizeIp(req.ip);
  if (!ip) return;
  const userAgent = req.get("user-agent")?.slice(0, 255) ?? null;
  const location = await lookupIpLocation(ip);

  // The alert follows the device, not the address: a phone on a mobile network
  // gets a new address every few minutes, and alerting per address mailed the
  // owner on every sign-in they made themselves.
  const [knownDevice] = await db.select({ id: loginIpsTable.id })
    .from(loginIpsTable)
    .where(and(
      eq(loginIpsTable.userId, authUser.id),
      sql`${loginIpsTable.userAgent} IS NOT DISTINCT FROM ${userAgent}`,
    ))
    .limit(1);

  const [firstSeen] = await db.insert(loginIpsTable)
    .values({
      userId: authUser.id,
      ip,
      userAgent,
      locationCity: location?.city ?? null,
      locationCountry: location?.country ?? null,
      locationCountryCode: location?.countryCode ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: loginIpsTable.id });

  if (!firstSeen) {
    await db.update(loginIpsTable)
      .set({ lastSeenAt: new Date() })
      .where(and(
        eq(loginIpsTable.userId, authUser.id),
        eq(loginIpsTable.ip, ip),
        sql`${loginIpsTable.userAgent} IS NOT DISTINCT FROM ${userAgent}`,
      ));
  }

  // A device that signed in before only refreshes the history.
  if (knownDevice) return;

  const recipientEmail = (profile.email ?? authUser.email ?? "").trim().toLowerCase();
  if (!options.notify || !profile.emailVerified || !recipientEmail) return;

  const deviceKey = crypto.createHash("sha256").update(userAgent ?? ip).digest("hex").slice(0, 24);
  await db.insert(emailOutboxTable).values({
    eventKey: `new-login-device:${authUser.id}:${deviceKey}`,
    userId: authUser.id,
    recipientEmail,
    recipientName: profile.name ?? profile.fullName ?? null,
    templateKey: "new_login_ip",
    payload: { ip, userAgent, location: formatIpLocation(location), loginAt: new Date().toISOString() },
  }).onConflictDoNothing();
}

function authUnavailable(res: Parameters<Parameters<typeof router.post>[1]>[1], operation: string, error: unknown): void {
  const cause = error instanceof Error && "cause" in error
    ? (error as Error & { cause?: unknown }).cause
    : undefined;
  logger.error({
    operation,
    code: cause && typeof cause === "object" && "code" in cause
      ? (cause as { code?: unknown }).code
      : undefined,
    message: error instanceof Error ? error.message : String(error),
  }, "Authentication dependency unavailable");
  res.status(503).json({ error: "Authentication service temporarily unavailable" });
}

async function requireHumanVerification(
  res: Parameters<Parameters<typeof router.post>[1]>[1],
  token: unknown,
  action: string,
  remoteIp?: string,
): Promise<boolean> {
  const verification = await verifyTurnstileToken(token, action, remoteIp);
  if (verification === "verified") return true;
  res.status(verification === "unavailable" ? 503 : 403).json({
    error: verification === "unavailable"
      ? "Human verification is temporarily unavailable. Please try again shortly."
      : "Complete the Cloudflare human verification and try again.",
  });
  return false;
}

function isUniqueViolation(error: unknown): boolean {
  const cause = error instanceof Error && "cause" in error ? (error as Error & { cause?: unknown }).cause : undefined;
  const code = (error as { code?: unknown })?.code ?? (cause as { code?: unknown })?.code;
  return code === "23505";
}

/**
 * Issues the AfuCloud identifier to an account created on the AfuCloud
 * dashboard, and only while it has no username. It runs at registration alone:
 * a login never assigns or changes a handle, so one a person set (or that
 * another Afu product set for them) always stands. A collision on the random
 * number draws another one.
 */
async function assignPlatformUsername(userId: string): Promise<string | null> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      return await db.transaction(async (tx) => {
        const [assigned] = await tx.update(profilesTable)
          .set({ username: generatePlatformUsername() })
          .where(and(eq(profilesTable.userId, userId), isNull(profilesTable.username)))
          .returning({ username: profilesTable.username });
        if (!assigned) {
          // The profile already owns a username (set concurrently); use that one.
          const [current] = await tx.select({ username: profilesTable.username })
            .from(profilesTable)
            .where(eq(profilesTable.userId, userId))
            .limit(1);
          return current?.username ?? null;
        }
        // AfuChat shows the handle on its own profile row, which its signup
        // trigger fills with `user_` plus the first characters of the account
        // id. The identifier replaces that generated handle so the same name
        // shows in AfuChat and everywhere else; a handle the person already
        // chose is left alone.
        await tx.execute(sql`
          UPDATE public.profiles
          SET handle = ${assigned.username}
          WHERE id = ${userId} AND handle = 'user_' || left(id::text, 8)
        `);
        return assigned.username;
      });
    } catch (error) {
      if (isUniqueViolation(error)) continue;
      throw error;
    }
  }
  return null;
}

async function ensureAfuCloudProfile(authUser: typeof authUsersTable.$inferSelect) {
  const [existing] = await db.select().from(profilesTable).where(eq(profilesTable.userId, authUser.id)).limit(1);
  const email = authUser.email?.trim().toLowerCase();
  if (!email) throw new Error("Supabase Auth user has no email address");
  const authName = getAuthName(email, authUser.rawUserMetaData);

  if (existing) {
    const updates: Partial<{
      email: string;
      emailVerified: boolean;
      name: string;
      fullName: string;
    }> = {};
    if (existing.email !== email) updates.email = email;
    if (authUser.emailConfirmedAt && !existing.emailVerified) updates.emailVerified = true;
    if (!existing.name) updates.name = authName;
    if (!existing.fullName) updates.fullName = authName;
    if (Object.keys(updates).length === 0) return existing;

    const [updated] = await db.update(profilesTable)
      .set(updates)
      .where(eq(profilesTable.userId, authUser.id))
      .returning();
    return updated ?? existing;
  }

  const emailMatches = await db.select().from(profilesTable)
    .where(sql`lower(${profilesTable.email}) = ${email}`)
    .limit(2);
  if (emailMatches.length > 1) {
    throw new Error("Multiple shared profiles use the Supabase Auth email");
  }
  const emailMatch = emailMatches[0];
  if (emailMatch) {
    if (emailMatch.userId === authUser.id) return emailMatch;
    if (emailMatch.userId != null) {
      throw new Error("Supabase Auth email is already linked to a different user");
    }
    if (!authUser.emailConfirmedAt || emailMatch.id !== authUser.id) {
      throw new Error("Unlinked shared profile cannot be safely claimed by this Auth user");
    }

    const [claimed] = await db.update(profilesTable)
      .set({
        id: authUser.id,
        userId: authUser.id,
        email,
        emailVerified: true,
        name: emailMatch.name ?? authName,
        fullName: emailMatch.fullName ?? authName,
      })
      .where(and(
        eq(profilesTable.id, emailMatch.id),
        sql`lower(${profilesTable.email}) = ${email}`,
        isNull(profilesTable.userId),
      ))
      .returning();
    if (claimed) return claimed;

    const [concurrentlyLinked] = await db.select().from(profilesTable)
      .where(eq(profilesTable.userId, authUser.id))
      .limit(1);
    if (concurrentlyLinked) return concurrentlyLinked;
    throw new Error("Shared profile changed before it could be linked");
  }

  try {
    const [profile] = await db.insert(profilesTable).values({
      id: authUser.id,
      userId: authUser.id,
      email,
      emailVerified: Boolean(authUser.emailConfirmedAt),
      name: authName,
      fullName: authName,
    }).returning();
    if (!profile) throw new Error("Shared profile creation returned no row");
    return profile;
  } catch (error) {
    const [concurrentProfile] = await db.select().from(profilesTable)
      .where(eq(profilesTable.userId, authUser.id))
      .limit(1);
    if (concurrentProfile) return concurrentProfile;
    throw error;
  }
}

function toApiUser(
  authUser: typeof authUsersTable.$inferSelect,
  profile: typeof profilesTable.$inferSelect,
) {
  return {
    id: authUser.id,
    email: authUser.email ?? profile.email,
    name: profile.name ?? profile.fullName ?? authUser.email?.split("@")[0] ?? "User",
    // The shared Afu handle: the same one in AfuChat and every other Afu product.
    username: profile.username ?? null,
    avatar: profile.avatar ?? profile.avatarUrl,
    emailVerified: Boolean(authUser.emailConfirmedAt),
    createdAt: authUser.createdAt,
    // Legal contact details used as the domain registrant.
    phone: profile.phone ?? null,
    company: profile.company ?? null,
    address: {
      street: profile.addressStreet ?? null,
      city: profile.addressCity ?? null,
      state: profile.addressState ?? null,
      postalCode: profile.addressPostalCode ?? null,
      countryCode: profile.addressCountry ?? null,
    },
  };
}

async function findSharedAuthUser(email: string) {
  try {
    const [authUser] = await db
      .select()
      .from(authUsersTable)
      .where(sql`lower(${authUsersTable.email}) = ${email}`)
      .limit(1);
    return authUser;
  } catch (error) {
    const cause = error instanceof Error && "cause" in error ? (error as Error & { cause?: unknown }).cause : undefined;
    console.error("Shared auth lookup failed", {
      code: cause && typeof cause === "object" && "code" in cause ? (cause as { code?: unknown }).code : undefined,
      message: cause instanceof Error ? cause.message : error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

// Dashboard session routes are intentionally separate from developer bearer-token routes.
router.post("/v1/dashboard/session/register", rejectDeveloperCredential, requireCsrf, async (req, res): Promise<void> => {
  const { password, name } = req.body ?? {};
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!email || typeof password !== "string" || typeof name !== "string" || !name.trim()) {
    res.status(400).json({ error: "email, password, and name are required" });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: "Password must be at least 8 characters" });
    return;
  }
  if (!(await requireHumanVerification(res, req.body?.turnstileToken, "afu_register", req.ip))) return;

  const existing = await findSharedAuthUser(email);
  if (existing) {
    res.status(409).json({ error: "Email already registered" });
    return;
  }
  const encryptedPassword = await hashPassword(password);
  const now = new Date();
  const [authUser] = await db.insert(authUsersTable).values({
    id: crypto.randomUUID(),
    aud: "authenticated",
    role: "authenticated",
    email,
    encryptedPassword,
    rawAppMetaData: { provider: "email", providers: ["email"] },
    createdAt: now,
    updatedAt: now,
    rawUserMetaData: { name },
  }).returning();
  const profile = await ensureAfuCloudProfile(authUser);
  // Registration on the AfuCloud dashboard is the only place an account is
  // issued the AfuCloud identifier. Signing in never assigns or changes one.
  const username = await assignPlatformUsername(authUser.id);
  const user = username ? { ...profile, username } : profile;
  // A brand-new account's first address is recorded silently: the owner does not
  // need an alert about the sign-up they just made.
  try {
    await recordAfuCloudSignIn(authUser, user, req, { notify: false });
  } catch (error) {
    logger.warn(
      { operation: "auth.register.new_ip_notice", message: error instanceof Error ? error.message : String(error) },
      "Sign-in address could not be recorded",
    );
  }
  const rawRefresh = generateSecureToken();
  const [session] = await db.insert(refreshTokensTable).values({
    userId: authUser.id,
    tokenHash: hashToken(rawRefresh),
    ...requestDevice(req),
    expiresAt: refreshTokenExpiresAt(),
  }).returning({ id: refreshTokensTable.id });
  const accessToken = signAccessToken({
    userId: authUser.id,
    email: authUser.email ?? email,
    sessionId: session?.id,
  });
  setDashboardCookies(res, accessToken, rawRefresh);
  res.status(201).json({ user: toApiUser(authUser, user) });
});

router.post("/v1/dashboard/session/login", rejectDeveloperCredential, requireCsrf, async (req, res): Promise<void> => {
  const { password } = req.body ?? {};
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!email || typeof password !== "string" || !password) {
    res.status(400).json({ error: "email and password are required" });
    return;
  }
  if (!(await requireHumanVerification(res, req.body?.turnstileToken, "afu_login", req.ip))) return;

  try {
    const sharedAuthUser = await findSharedAuthUser(email);
    if (!sharedAuthUser) {
      res.status(401).json({ error: "Invalid credentials" });
      return;
    }
    const valid = await verifyPassword(password, sharedAuthUser.encryptedPassword);
    if (!valid) {
      res.status(401).json({ error: "Invalid credentials" });
      return;
    }
    const user = await ensureAfuCloudProfile(sharedAuthUser);
    try {
      await recordAfuCloudSignIn(sharedAuthUser, user, req, { notify: true });
    } catch (error) {
      logger.warn(
        { operation: "auth.login.new_ip_notice", message: error instanceof Error ? error.message : String(error) },
        "New sign-in notice could not be recorded",
      );
    }
    const rawRefresh = generateSecureToken();
    const [session] = await db.insert(refreshTokensTable).values({
      userId: sharedAuthUser.id,
      tokenHash: hashToken(rawRefresh),
      ...requestDevice(req),
      expiresAt: refreshTokenExpiresAt(),
    }).returning({ id: refreshTokensTable.id });
    const accessToken = signAccessToken({
      userId: sharedAuthUser.id,
      email: sharedAuthUser.email ?? email,
      sessionId: session?.id,
    });
    setDashboardCookies(res, accessToken, rawRefresh);
    res.json({ user: toApiUser(sharedAuthUser, user) });
  } catch (error) {
    authUnavailable(res, "auth.login", error);
  }
});

router.post("/v1/dashboard/session/logout", rejectDeveloperCredential, requireCsrf, async (req, res): Promise<void> => {
  const refreshToken = req.cookies?.[DASHBOARD_REFRESH_COOKIE];
  if (typeof refreshToken === "string" && refreshToken.length > 0) {
    await db.delete(refreshTokensTable).where(eq(refreshTokensTable.tokenHash, hashToken(refreshToken)));
  }
  clearDashboardCookies(res);
  res.json({ message: "Logged out" });
});

router.post("/v1/dashboard/session/refresh", rejectDeveloperCredential, requireCsrf, async (req, res): Promise<void> => {
  const refreshToken = req.cookies?.[DASHBOARD_REFRESH_COOKIE];
  if (!refreshToken) {
    clearDashboardCookies(res);
    res.status(401).json({ error: "Dashboard session expired" });
    return;
  }
  const [record] = await db.select().from(refreshTokensTable)
    .where(eq(refreshTokensTable.tokenHash, hashToken(refreshToken))).limit(1);
  if (!record || record.expiresAt < new Date()) {
    clearDashboardCookies(res);
    res.status(401).json({ error: "Invalid or expired dashboard session" });
    return;
  }
  const [authUser] = await db.select().from(authUsersTable).where(eq(authUsersTable.id, record.userId)).limit(1);
  if (!authUser) {
    clearDashboardCookies(res);
    res.status(401).json({ error: "User not found" });
    return;
  }
  const user = await ensureAfuCloudProfile(authUser);
  const newRaw = generateSecureToken();
  await db.delete(refreshTokensTable).where(eq(refreshTokensTable.id, record.id));
  const [session] = await db.insert(refreshTokensTable).values({
    userId: authUser.id,
    tokenHash: hashToken(newRaw),
    ip: record.ip ?? normalizeIp(req.ip),
    userAgent: record.userAgent ?? requestDevice(req).userAgent,
    expiresAt: refreshTokenExpiresAt(),
  }).returning({ id: refreshTokensTable.id });
  const accessToken = signAccessToken({
    userId: authUser.id,
    email: authUser.email ?? "",
    sessionId: session?.id,
  });
  setDashboardCookies(res, accessToken, newRaw);
  res.json({ user: toApiUser(authUser, user) });
});

router.get("/v1/dashboard/session/me", requireDashboardSession, async (req: AuthRequest, res): Promise<void> => {
  const [authUser] = await db.select().from(authUsersTable).where(eq(authUsersTable.id, req.userId!)).limit(1);
  if (!authUser) { res.status(404).json({ error: "User not found" }); return; }
  const profile = await ensureAfuCloudProfile(authUser);
  res.json(toApiUser(authUser, profile));
});

// GET /v1/dashboard/session/sign-ins — AfuCloud's own sign-in history for this account.
router.get("/v1/dashboard/session/sign-ins", requireDashboardSession, async (req: AuthRequest, res): Promise<void> => {
  const rows = await db.select()
    .from(loginIpsTable)
    .where(eq(loginIpsTable.userId, req.userId!))
    .orderBy(desc(loginIpsTable.lastSeenAt))
    .limit(10);
  const current = await currentSessionDevice(req);
  res.json({
    signIns: rows.map((row) => ({
      id: row.id,
      ip: row.ip,
      userAgent: row.userAgent,
      location: formatIpLocation({ city: row.locationCity, country: row.locationCountry }),
      firstSeenAt: row.firstSeenAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      current: isCurrentSessionRow(row, current, req),
    })),
  });
});

// DELETE /v1/dashboard/session/sign-ins/:id — ends every session on one device
// and forgets it. The device making the request keeps its own session.
router.delete("/v1/dashboard/session/sign-ins/:id", requireDashboardSession, async (req: AuthRequest, res): Promise<void> => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    res.status(404).json({ error: "Sign-in not found" });
    return;
  }
  const [row] = await db.select()
    .from(loginIpsTable)
    .where(and(eq(loginIpsTable.id, id), eq(loginIpsTable.userId, req.userId!)))
    .limit(1);
  if (!row) {
    res.status(404).json({ error: "Sign-in not found" });
    return;
  }

  const current = await currentSessionDevice(req);
  if (isCurrentSessionRow(row, current, req)) {
    res.status(409).json({ error: "This is the device you are using. Sign out instead." });
    return;
  }

  await db.delete(refreshTokensTable).where(and(
    eq(refreshTokensTable.userId, req.userId!),
    eq(refreshTokensTable.ip, row.ip),
    sql`${refreshTokensTable.userAgent} IS NOT DISTINCT FROM ${row.userAgent}`,
  ));
  await db.delete(loginIpsTable).where(eq(loginIpsTable.id, row.id));
  res.json({ message: "Device signed out" });
});

// PATCH /v1/auth/me/update
router.patch("/v1/dashboard/session/me/update", requireDashboardSession, async (req: AuthRequest, res): Promise<void> => {
  const body = (req.body ?? {}) as Record<string, any>;
  const updates: Record<string, unknown> = {};
  if (body.name != null) updates.name = body.name;
  if (body.avatar !== undefined) updates.avatar = body.avatar;
  if (body.username !== undefined) {
    const username = normalizeUsername(body.username);
    if (!username) { res.status(400).json({ error: "Enter a username." }); return; }
    // The current handle is accepted unchanged, including a platform-issued one.
    const [current] = await db.select({ username: profilesTable.username })
      .from(profilesTable)
      .where(eq(profilesTable.userId, req.userId!))
      .limit(1);
    if (username !== current?.username) {
      const invalid = usernameError(username);
      if (invalid) { res.status(400).json({ error: invalid }); return; }
      updates.username = username;
    }
  }
  // Legal contact details used as the domain registrant.
  for (const field of ["phone", "company"] as const) {
    const value = body[field];
    if (value === undefined) continue;
    updates[field] = typeof value === "string" && value.trim() ? value.trim() : null;
  }
  const address = body.address && typeof body.address === "object" && !Array.isArray(body.address)
    ? body.address as Record<string, unknown>
    : null;
  if (address) {
    const columns = {
      street: "addressStreet",
      city: "addressCity",
      state: "addressState",
      postalCode: "addressPostalCode",
      countryCode: "addressCountry",
    } as const;
    for (const [field, column] of Object.entries(columns)) {
      const value = address[field];
      if (value === undefined) continue;
      const text = typeof value === "string" ? value.trim() : "";
      updates[column] = field === "countryCode" && text ? text.toUpperCase() : (text || null);
    }
  }
  if (Object.keys(updates).length === 0) { res.status(400).json({ error: "Nothing to update" }); return; }
  let profile: typeof profilesTable.$inferSelect | undefined;
  try {
    [profile] = await db.update(profilesTable).set(updates).where(eq(profilesTable.userId, req.userId!)).returning();
  } catch (error) {
    if (updates.username && isUniqueViolation(error)) {
      res.status(409).json({ error: "That username is already taken." });
      return;
    }
    throw error;
  }
  const [authUser] = await db.select().from(authUsersTable).where(eq(authUsersTable.id, req.userId!)).limit(1);
  if (!profile || !authUser) { res.status(404).json({ error: "User not found" }); return; }
  res.json(toApiUser(authUser, profile));
});

// PATCH /v1/auth/me/password
router.patch("/v1/dashboard/session/me/password", requireDashboardSession, async (req: AuthRequest, res): Promise<void> => {
  const { currentPassword, newPassword } = req.body ?? {};
  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: "currentPassword and newPassword are required" });
    return;
  }
  if (newPassword.length < 8) {
    res.status(400).json({ error: "Password must be at least 8 characters" });
    return;
  }
  const [authUser] = await db.select().from(authUsersTable).where(eq(authUsersTable.id, req.userId!)).limit(1);
  if (!authUser) { res.status(404).json({ error: "User not found" }); return; }
  const valid = await verifyPassword(currentPassword, authUser.encryptedPassword);
  if (!valid) {
    res.status(401).json({ error: "Current password is incorrect" });
    return;
  }
  const encryptedPassword = await hashPassword(newPassword);
  await db.update(authUsersTable)
    .set({ encryptedPassword, updatedAt: new Date() })
    .where(eq(authUsersTable.id, req.userId!));
  res.json({ message: "Password updated successfully" });
});

const DEFAULT_PUBLIC_SITE_URL = "https://cloud.afuchat.com";
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

/**
 * AfuCloud mints and emails its own reset links instead of calling Supabase's
 * recovery endpoint, so AfuChat's password-reset mailer and templates stay
 * untouched. Only a hash of the token is stored, in AfuCloud's own schema.
 */
function passwordResetUrl(token: string): string {
  let siteUrl = DEFAULT_PUBLIC_SITE_URL;
  try {
    const configured = new URL(process.env.PUBLIC_SITE_URL ?? DEFAULT_PUBLIC_SITE_URL);
    if (configured.protocol === "https:" && configured.hostname === "cloud.afuchat.com") {
      siteUrl = configured.origin;
    }
  } catch {}
  const url = new URL("/reset-password", siteUrl);
  url.searchParams.set("token", token);
  return url.toString();
}

// POST /v1/dashboard/session/forgot-password
router.post("/v1/dashboard/session/forgot-password", rejectDeveloperCredential, requireCsrf, async (req, res): Promise<void> => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: "Enter a valid email address." });
    return;
  }
  if (!(await requireHumanVerification(res, req.body?.turnstileToken, "afu_reset", req.ip))) return;

  // The same answer either way, so the endpoint cannot be used to discover accounts.
  const response = { message: "If an AfuCloud account uses that address, a reset link is on its way." };

  try {
    const authUser = await findSharedAuthUser(email);
    if (!authUser || !authUser.emailConfirmedAt) {
      res.status(202).json(response);
      return;
    }
    const [profile] = await db.select().from(profilesTable).where(eq(profilesTable.userId, authUser.id)).limit(1);
    const rawToken = generateSecureToken();
    await db.delete(passwordResetTokensTable).where(and(
      eq(passwordResetTokensTable.userId, authUser.id),
      isNull(passwordResetTokensTable.usedAt),
    ));
    const [created] = await db.insert(passwordResetTokensTable).values({
      userId: authUser.id,
      tokenHash: hashToken(rawToken),
      expiresAt: new Date(Date.now() + PASSWORD_RESET_TTL_MS),
      requestedIp: normalizeIp(req.ip),
    }).returning({ id: passwordResetTokensTable.id });
    if (!created) {
      res.status(202).json(response);
      return;
    }
    await db.insert(emailOutboxTable).values({
      eventKey: `password-reset:${created.id}`,
      userId: authUser.id,
      recipientEmail: email,
      recipientName: profile?.name ?? profile?.fullName ?? null,
      templateKey: "password_reset",
      payload: { resetUrl: passwordResetUrl(rawToken) },
    }).onConflictDoNothing();
  } catch (error) {
    authUnavailable(res, "auth.forgot_password", error);
    return;
  }

  res.status(202).json(response);
});

// POST /v1/dashboard/session/reset-password
router.post("/v1/dashboard/session/reset-password", rejectDeveloperCredential, requireCsrf, async (req, res): Promise<void> => {
  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!token || token.length > 512) {
    res.status(400).json({ error: "This reset link is not valid. Request a new one." });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: "Password must be at least 8 characters" });
    return;
  }

  try {
    const [record] = await db.select()
      .from(passwordResetTokensTable)
      .where(eq(passwordResetTokensTable.tokenHash, hashToken(token)))
      .limit(1);
    if (!record || record.usedAt || record.expiresAt.getTime() < Date.now()) {
      res.status(400).json({ error: "This reset link has expired or was already used. Request a new one." });
      return;
    }

    const encryptedPassword = await hashPassword(password);
    await db.update(authUsersTable)
      .set({ encryptedPassword, updatedAt: new Date() })
      .where(eq(authUsersTable.id, record.userId));
    await db.update(passwordResetTokensTable)
      .set({ usedAt: new Date() })
      .where(eq(passwordResetTokensTable.id, record.id));
    // A reset ends every existing session: the old password may be in someone else's hands.
    await db.delete(refreshTokensTable).where(eq(refreshTokensTable.userId, record.userId));
  } catch (error) {
    authUnavailable(res, "auth.reset_password", error);
    return;
  }

  res.json({ message: "Password updated. Sign in with your new password." });
});

export default router;
