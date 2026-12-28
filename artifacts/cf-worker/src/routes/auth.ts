import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { Hono } from "hono";
import type { Context } from "hono";
import type { Env, AuthVariables } from "../types";
import { createDbClient, type DbClient } from "../lib/db";
import { enqueueEmailForUser } from "../lib/email-outbox";
import { getTurnstileSiteKey, isTurnstileEnforced, verifyTurnstileToken } from "../lib/turnstile";
import { formatIpLocation, requestIpLocation, type IpLocation } from "../lib/ip-location";
import {
  findSupabaseUserByEmail,
  resendSignupConfirmation,
  signInWithSupabase,
  signUpWithSupabase,
  SupabaseAuthError,
  updatePasswordWithSupabase,
  verifySignupEmailWithSupabase,
} from "../lib/supabase-auth";
import {
  signAccessToken,
  generateSecureToken,
  hashToken,
  refreshTokenExpiresAt,
} from "../lib/auth";
import { generatePlatformUsername, normalizeUsername, usernameError } from "../lib/username";
import { ensureAccountOrganization } from "../lib/organization-context";
import {
  DASHBOARD_ACCESS_COOKIE,
  DASHBOARD_CSRF_COOKIE,
  DASHBOARD_REFRESH_COOKIE,
  requireCsrf,
  requireDashboardSession,
  rejectDeveloperCredential,
} from "../middleware/auth";

const auth = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
const ACCESS_COOKIE_MAX_AGE = 60 * 60;
// 400 days is the longest lifetime browsers keep a persistent cookie, and every
// silent refresh renews it, so a returning visitor stays signed in until they
// sign out or clear their browser data.
const REFRESH_COOKIE_MAX_AGE = 400 * 24 * 60 * 60;
const DEFAULT_PUBLIC_SITE_URL = "https://cloud.afuchat.com";

function normalizeClientIp(value: string | undefined | null): string | null {
  const ip = typeof value === "string" ? value.trim() : "";
  if (!ip) return null;
  return ip.replace(/^::ffff:/, "").slice(0, 64);
}

async function shortHash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 24);
}

/**
 * Records the sign-in address in AfuCloud's own history and, the first time a
 * device is seen for an account, queues an AfuCloud security email.
 *
 * The history lives in AfuCloud's schema, so a sign-in on another Afu product
 * neither suppresses an AfuCloud alert nor triggers one on AfuCloud's behalf.
 */
async function recordAfuCloudSignIn(
  db: DbClient,
  user: { user_id: string; email?: string | null; email_verified?: boolean; name?: string | null; full_name?: string | null },
  ip: string | null,
  userAgent: string | null,
  location: IpLocation | null,
  notify: boolean,
): Promise<void> {
  if (!ip) return;
  // The alert follows the device, not the address: a phone on a mobile network
  // gets a new address every few minutes, and alerting per address mailed the
  // owner on every sign-in they made themselves.
  const knownDevice = await db.hasLoginDevice(user.user_id, userAgent);
  await db.recordLoginIp({
    user_id: user.user_id,
    ip,
    user_agent: userAgent,
    location_city: location?.city ?? null,
    location_country: location?.country ?? null,
    location_country_code: location?.countryCode ?? null,
  });
  // A device that signed in before only refreshes the history.
  if (knownDevice || !notify) return;

  const recipientEmail = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  if (!user.email_verified || !recipientEmail) return;

  await db.enqueueEmailOutbox({
    event_key: `new-login-device:${user.user_id}:${await shortHash(userAgent ?? ip)}`,
    user_id: user.user_id,
    recipient_email: recipientEmail,
    recipient_name: user.name ?? user.full_name ?? null,
    template_key: "new_login_ip",
    payload: { ip, userAgent, location: formatIpLocation(location), loginAt: new Date().toISOString() },
    status: "pending",
  });
}

function clientAddress(headers: { ip?: string; forwarded?: string }): string | null {
  return normalizeClientIp(headers.ip) ?? normalizeClientIp(headers.forwarded?.split(",")[0]);
}

type AuthContext = Context<{ Bindings: Env; Variables: AuthVariables }>;

/** The address and device a dashboard session is created on. */
function requestDevice(c: AuthContext): { ip: string | null; userAgent: string | null } {
  return {
    ip: clientAddress({ ip: c.req.header("CF-Connecting-IP"), forwarded: c.req.header("X-Forwarded-For") }),
    userAgent: c.req.header("User-Agent")?.slice(0, 255) ?? null,
  };
}

/** The address and device of the session making this request, when known. */
async function currentSessionDevice(
  db: DbClient,
  sessionId: string | undefined,
): Promise<{ ip: string | null; user_agent: string | null } | null> {
  if (!sessionId) return null;
  return db.getRefreshTokenById(sessionId);
}

function isCurrentSessionRow(
  row: { ip: string; user_agent: string | null },
  current: { ip: string | null; user_agent: string | null } | null,
  requestIp: string | null,
): boolean {
  if (!current) return row.ip === requestIp;
  return row.ip === current.ip && (row.user_agent ?? null) === (current.user_agent ?? null);
}

function confirmationRedirectUrl(env: Env): string {
  let siteUrl = DEFAULT_PUBLIC_SITE_URL;
  try {
    const configured = new URL(env.PUBLIC_SITE_URL ?? DEFAULT_PUBLIC_SITE_URL);
    if (configured.protocol === "https:" && configured.hostname === "cloud.afuchat.com") {
      siteUrl = configured.origin;
    }
  } catch {}
  const redirect = new URL("/login", siteUrl);
  redirect.searchParams.set("confirmed", "1");
  return redirect.toString();
}

function normalizedAuthError(error: unknown): { status: number | null; code: string | null; text: string } {
  if (!(error instanceof SupabaseAuthError)) return { status: null, code: null, text: "" };
  return {
    status: error.status,
    code: error.code,
    text: `${error.code ?? ""} ${error.message}`.toLowerCase(),
  };
}

function signUpFailure(error: unknown): {
  status: 400 | 409 | 429 | 503;
  message: string;
  confirmationMayHaveBeenSent?: boolean;
} {
  const authError = normalizedAuthError(error);
  if (/already registered|already exists|user_already_exists/.test(authError.text)) {
    return { status: 409, message: "An Afu account already uses this email. Sign in instead." };
  }
  if (/invalid email|email_address_invalid/.test(authError.text)) {
    return { status: 400, message: "Enter a valid email address." };
  }
  if (/password.*(weak|short|characters)|weak_password/.test(authError.text)) {
    return { status: 400, message: "Choose a stronger password and try again." };
  }
  if (/rate.?limit|over_email_send_rate_limit/.test(authError.text) || authError.status === 429) {
    return { status: 429, message: "Too many confirmation emails were requested. Wait a few minutes and try again." };
  }
  if (/signup.*(disabled|not allowed)|signups_not_allowed/.test(authError.text)) {
    return { status: 503, message: "New account registration is temporarily unavailable." };
  }
  if (authError.code === "auth_not_configured" || authError.status === 401 || authError.status === 403) {
    return { status: 503, message: "New account registration is temporarily unavailable." };
  }
  if (!authError.status || authError.status >= 500) {
    return {
      status: 503,
      message: "We couldn't confirm whether signup completed. Check your email for a confirmation link; if none arrived, request another.",
      confirmationMayHaveBeenSent: true,
    };
  }
  return { status: 400, message: "We couldn't create the account. Check your details and try again." };
}

function loginFailure(error: unknown): { status: 401 | 403 | 503; message: string } {
  const authError = normalizedAuthError(error);
  if (/email not confirmed|email_not_confirmed/.test(authError.text)) {
    return { status: 403, message: "Confirm your email address before signing in. Use the link in your confirmation email." };
  }
  if (authError.status === 400 || authError.status === 401) {
    return { status: 401, message: "Invalid email or password." };
  }
  return { status: 503, message: "AfuCloud could not sign you in right now. Please try again shortly." };
}

function sessionCookieOptions(c: { env: Env }, httpOnly: boolean, maxAge: number) {
  return {
    httpOnly,
    secure: c.env.NODE_ENV !== "development",
    sameSite: c.env.NODE_ENV === "development" ? "Lax" as const : "None" as const,
    path: "/",
    maxAge,
  };
}

function setDashboardCookies(c: { env: Env }, accessToken: string, refreshToken: string): void {
  setCookie(c as never, DASHBOARD_ACCESS_COOKIE, accessToken, sessionCookieOptions(c, true, ACCESS_COOKIE_MAX_AGE));
  setCookie(c as never, DASHBOARD_REFRESH_COOKIE, refreshToken, sessionCookieOptions(c, true, REFRESH_COOKIE_MAX_AGE));
}

function clearDashboardCookies(c: { env: Env }): void {
  const options = { path: "/", secure: c.env.NODE_ENV !== "development" };
  deleteCookie(c as never, DASHBOARD_ACCESS_COOKIE, options);
  deleteCookie(c as never, DASHBOARD_REFRESH_COOKIE, options);
  deleteCookie(c as never, DASHBOARD_CSRF_COOKIE, options);
}

function responseUser(user: {
  user_id: string;
  email: string;
  name: string;
  avatar: string | null;
  username?: string | null;
  email_verified: boolean;
  created_at: string;
  phone?: string | null;
  company?: string | null;
  address_street?: string | null;
  address_city?: string | null;
  address_state?: string | null;
  address_postal_code?: string | null;
  address_country?: string | null;
}) {
  return {
    id: user.user_id,
    email: user.email,
    name: user.name,
    // The shared Afu handle: the same one in AfuChat and every other Afu product.
    username: user.username ?? null,
    avatar: user.avatar,
    emailVerified: user.email_verified,
    createdAt: user.created_at,
    // Legal contact details used as the domain registrant.
    phone: user.phone ?? null,
    company: user.company ?? null,
    address: {
      street: user.address_street ?? null,
      city: user.address_city ?? null,
      state: user.address_state ?? null,
      postalCode: user.address_postal_code ?? null,
      countryCode: user.address_country ?? null,
    },
  };
}

const PROFILE_TEXT_FIELDS = {
  phone: "phone",
  company: "company",
} as const;

const PROFILE_ADDRESS_FIELDS = {
  street: "address_street",
  city: "address_city",
  state: "address_state",
  postalCode: "address_postal_code",
  countryCode: "address_country",
} as const;

function profileContactUpdates(body: Record<string, unknown>): Record<string, unknown> {
  const updates: Record<string, unknown> = {};
  for (const [field, column] of Object.entries(PROFILE_TEXT_FIELDS)) {
    const value = body[field];
    if (value === undefined) continue;
    updates[column] = typeof value === "string" && value.trim() ? value.trim() : null;
  }
  const address = body.address && typeof body.address === "object" && !Array.isArray(body.address)
    ? body.address as Record<string, unknown>
    : null;
  if (!address) return updates;
  for (const [field, column] of Object.entries(PROFILE_ADDRESS_FIELDS)) {
    const value = address[field];
    if (value === undefined) continue;
    const text = typeof value === "string" ? value.trim() : "";
    updates[column] = field === "countryCode" && text ? text.toUpperCase() : (text || null);
  }
  return updates;
}

function getAuthName(email: string, metadata: unknown): string {
  const values = metadata && typeof metadata === "object" ? metadata as Record<string, unknown> : {};
  const name = values.name ?? values.full_name ?? values.display_name;
  return typeof name === "string" && name.trim() ? name.trim() : email.split("@")[0];
}

/**
 * Issues the AfuCloud identifier to an account created on the AfuCloud
 * dashboard, and only while it has no username. It runs at registration alone:
 * a login never assigns or changes a handle, so one a person set (or that
 * another Afu product set for them) always stands. A collision on the random
 * number draws another one.
 */
async function assignPlatformUsername(
  db: ReturnType<typeof createDbClient>,
  userId: string,
): Promise<string | null> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const result = await db.assignUsernameIfMissing(userId, generatePlatformUsername());
    if (result.row?.username) {
      // AfuChat keeps its own profile row per account and shows that row's
      // handle, so the identifier must replace the generated `user_<id>` handle
      // there too. A handle the person already chose is never matched.
      try {
        await db.assignPublicHandle(userId, result.row.username as string);
      } catch {
        console.error("[AfuCloud Auth] AfuChat profile handle could not be updated");
      }
      return result.row.username as string;
    }
    if (!result.conflict) return null;
  }
  return null;
}

async function ensureAfuCloudProfile(
  db: ReturnType<typeof createDbClient>,
  authUser: { id: string; email?: string; user_metadata?: Record<string, unknown>; email_confirmed_at?: string | null },
) {
  const existing = await db.getUserById(authUser.id);
  const email = authUser.email?.trim().toLowerCase();
  if (!email) throw new Error("Supabase Auth user has no email address");
  if (existing) {
    const updates: Record<string, unknown> = {};
    if (existing.email !== email) updates.email = email;
    if (authUser.email_confirmed_at && !existing.email_verified) updates.email_verified = true;
    const metadata = authUser.user_metadata ?? {};
    const candidateName = metadata.name ?? metadata.full_name ?? metadata.display_name;
    const name = typeof candidateName === "string" ? candidateName.trim() : "";
    if (name && existing.name !== name) updates.name = name;
    return Object.keys(updates).length
      ? (await db.updateUser(authUser.id, updates)) ?? { ...existing, ...updates }
      : existing;
  }

  // Some legacy Auth triggers created an email-only profile before the
  // shared user_id link was installed. Claim it only after Supabase confirms
  // the email, and only while the profile remains unlinked.
  if (authUser.email_confirmed_at) {
    const emailProfile = await db.getUserByEmail(email);
    const profileEmail = typeof emailProfile?.email === "string"
      ? emailProfile.email.trim().toLowerCase()
      : "";
    if (emailProfile && profileEmail === email && emailProfile.user_id === authUser.id) {
      return emailProfile;
    }
    if (emailProfile && profileEmail === email && emailProfile.user_id == null && emailProfile.id) {
      const linked = await db.linkUnlinkedUser(emailProfile.id, authUser.id, emailProfile.email);
      if (linked) return linked;
      const concurrentlyLinked = await db.getUserById(authUser.id);
      if (concurrentlyLinked) return concurrentlyLinked;
    }
    if (emailProfile && profileEmail === email && emailProfile.user_id) {
      console.error("[AfuCloud Auth] shared email profile belongs to another Auth user");
      throw new Error("Shared profile identity conflict");
    }
  }

  return db.createUser({
    id: authUser.id,
    user_id: authUser.id,
    email,
    name: getAuthName(email, authUser.user_metadata),
    email_verified: Boolean(authUser.email_confirmed_at),
  });
}

auth.get("/csrf", rejectDeveloperCredential, async (c) => {
  // The token is only valid alongside the cookie set with this response, so it
  // must never be cached by the browser or an intermediate proxy.
  c.header("Cache-Control", "no-store");
  const existing = getCookie(c, DASHBOARD_CSRF_COOKIE);
  const csrfToken = typeof existing === "string" && /^[a-f0-9]{64}$/i.test(existing)
    ? existing
    : generateSecureToken();
  setCookie(c, DASHBOARD_CSRF_COOKIE, csrfToken, sessionCookieOptions(c, false, REFRESH_COOKIE_MAX_AGE));
  return c.json({ csrfToken, turnstileSiteKey: getTurnstileSiteKey(c.env) });
});

auth.post("/register", rejectDeveloperCredential, requireCsrf, async (c) => {
  const payload = await c.req.json().catch(() => null);
  const body = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  const { password, name } = body;
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || typeof password !== "string" || typeof name !== "string" || !name.trim()) {
    return c.json({ error: "email, password, and name are required" }, 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return c.json({ error: "Enter a valid email address." }, 400);
  if (password.length < 8) return c.json({ error: "Password must be at least 8 characters" }, 400);

  const verification = !isTurnstileEnforced(c.env)
    && (typeof body.turnstileToken !== "string" || body.turnstileToken.length === 0)
    ? "verified"
    : await verifyTurnstileToken(c.env, body.turnstileToken, "afu_register", c.req.header("CF-Connecting-IP"));
  if (verification !== "verified") {
    return c.json({
      error: verification === "unavailable"
        ? "Human verification is temporarily unavailable. Please try again shortly."
        : "Complete the Cloudflare human verification and try again.",
    }, verification === "unavailable" ? 503 : 403);
  }

  const db = createDbClient(c.env);
  let existing;
  try {
    existing = await db.getUserByEmail(email);
  } catch {
    console.error("[AfuCloud Auth] shared profile lookup failed before signup");
    return c.json({ error: "Registration is temporarily unavailable. Please try again shortly." }, 503);
  }
  if (existing) return c.json({ error: "An Afu account already uses this email. Sign in instead." }, 409);

  let authUser;
  try {
    authUser = await signUpWithSupabase(c.env, email, password, name.trim(), confirmationRedirectUrl(c.env));
  } catch (error) {
    const failure = signUpFailure(error);
    const authError = normalizedAuthError(error);
    console.error("[AfuCloud Auth] sign-up rejected", { status: authError.status, code: authError.code });
    return c.json({
      error: failure.message,
      ...(failure.confirmationMayHaveBeenSent ? { confirmationMayHaveBeenSent: true } : {}),
    }, failure.status);
  }
  const confirmationRequired = !authUser.email_confirmed_at;
  let user;
  try {
    const profile = await ensureAfuCloudProfile(db, authUser);
    // Registration on the AfuCloud dashboard is the only place an account is
    // issued the AfuCloud identifier. Signing in never assigns or changes one.
    const username = await assignPlatformUsername(db, authUser.id);
    user = username ? { ...profile, username } : profile;
  } catch {
    console.error("[AfuCloud Auth] shared profile setup deferred after signup");
    if (confirmationRequired) return c.json({ confirmationRequired: true, email }, 202);
    return c.json({ error: "Your account was created, but setup could not finish. Please sign in shortly." }, 503);
  }
  // Every account owns an organization the moment it exists, so the dashboard
  // never starts on an account without one.
  try {
    await ensureAccountOrganization(db, user.user_id);
  } catch {
    console.error("[AfuCloud Auth] organization provisioning deferred after signup");
  }
  await db.logActivity({ user_id: user.user_id, action: "register", resource: "user", resource_id: user.user_id });
  // A brand-new account's first address is recorded silently: the owner does not
  // need an alert about the sign-up they just made.
  try {
    await recordAfuCloudSignIn(
      db,
      user,
      clientAddress({ ip: c.req.header("CF-Connecting-IP"), forwarded: c.req.header("X-Forwarded-For") }),
      c.req.header("User-Agent")?.slice(0, 255) ?? null,
      requestIpLocation(c.req.raw.cf),
      false,
    );
  } catch {
    console.error("[AfuCloud Auth] sign-in address could not be recorded");
  }

  if (confirmationRequired) {
    return c.json({ confirmationRequired: true, email: user.email }, 202);
  }

  const device = requestDevice(c);
  const rawRefresh = generateSecureToken();
  const session = await db.createRefreshToken({
    user_id: user.user_id,
    token_hash: await hashToken(rawRefresh),
    expires_at: refreshTokenExpiresAt(),
    ip: device.ip,
    user_agent: device.userAgent,
  });
  const accessToken = await signAccessToken(
    { userId: user.user_id, email: user.email, sessionId: session?.id },
    c.env,
  );
  setDashboardCookies(c, accessToken, rawRefresh);
  return c.json({ user: responseUser(user) }, 201);
});

auth.post("/resend-confirmation", rejectDeveloperCredential, requireCsrf, async (c) => {
  const payload = await c.req.json().catch(() => null);
  const body = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return c.json({ error: "Enter a valid email address." }, 400);
  }

  const verification = !isTurnstileEnforced(c.env)
    && (typeof body.turnstileToken !== "string" || body.turnstileToken.length === 0)
    ? "verified"
    : await verifyTurnstileToken(c.env, body.turnstileToken, "afu_resend", c.req.header("CF-Connecting-IP"));
  if (verification !== "verified") {
    return c.json({
      error: verification === "unavailable"
        ? "Human verification is temporarily unavailable. Please try again shortly."
        : "Complete the Cloudflare human verification and try again.",
    }, verification === "unavailable" ? 503 : 403);
  }

  try {
    await resendSignupConfirmation(c.env, email, confirmationRedirectUrl(c.env));
  } catch (error) {
    const authError = normalizedAuthError(error);
    console.warn("[AfuCloud Auth] confirmation resend rejected", { status: authError.status, code: authError.code });
    if (/rate.?limit|over_email_send_rate_limit/.test(authError.text) || authError.status === 429) {
      return c.json({ error: "Too many confirmation emails were requested. Wait a few minutes and try again." }, 429);
    }
    if (!authError.status || authError.status >= 500) {
      return c.json({ error: "Could not send a confirmation email right now. Please try again shortly." }, 503);
    }
  }

  return c.json({ message: "If this account needs verification, a confirmation email has been sent." }, 202);
});

/**
 * AfuCloud mints and emails its own reset links instead of calling Supabase's
 * recovery endpoint, so AfuChat's password-reset mailer and templates stay
 * untouched. Only a hash of the token is stored, in AfuCloud's own schema.
 */
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

function passwordResetUrl(env: Env, token: string): string {
  let siteUrl = DEFAULT_PUBLIC_SITE_URL;
  try {
    const configured = new URL(env.PUBLIC_SITE_URL ?? DEFAULT_PUBLIC_SITE_URL);
    if (configured.protocol === "https:" && configured.hostname === "cloud.afuchat.com") {
      siteUrl = configured.origin;
    }
  } catch {}
  const url = new URL("/reset-password", siteUrl);
  url.searchParams.set("token", token);
  return url.toString();
}

auth.post("/forgot-password", rejectDeveloperCredential, requireCsrf, async (c) => {
  const payload = await c.req.json().catch(() => null);
  const body = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return c.json({ error: "Enter a valid email address." }, 400);
  }

  const verification = !isTurnstileEnforced(c.env)
    && (typeof body.turnstileToken !== "string" || body.turnstileToken.length === 0)
    ? "verified"
    : await verifyTurnstileToken(c.env, body.turnstileToken, "afu_reset", c.req.header("CF-Connecting-IP"));
  if (verification !== "verified") {
    return c.json({
      error: verification === "unavailable"
        ? "Human verification is temporarily unavailable. Please try again shortly."
        : "Complete the Cloudflare human verification and try again.",
    }, verification === "unavailable" ? 503 : 403);
  }

  // The same answer either way, so the endpoint cannot be used to discover accounts.
  const response = { message: "If an AfuCloud account uses that address, a reset link is on its way." };

  try {
    const db = createDbClient(c.env);
    const authUser = await findSupabaseUserByEmail(c.env, email);
    if (!authUser || !authUser.email_confirmed_at) return c.json(response, 202);

    const profile = await db.getUserById(authUser.id).catch(() => null);
    const rawToken = generateSecureToken();
    await db.deleteUnusedPasswordResetTokens(authUser.id);
    const created = await db.createPasswordResetToken({
      user_id: authUser.id,
      token_hash: await hashToken(rawToken),
      expires_at: new Date(Date.now() + PASSWORD_RESET_TTL_MS).toISOString(),
      requested_ip: normalizeClientIp(c.req.header("CF-Connecting-IP")),
    });
    if (!created) return c.json(response, 202);

    await db.enqueueEmailOutbox({
      event_key: `password-reset:${created.id}`,
      user_id: authUser.id,
      recipient_email: email,
      recipient_name: typeof profile?.name === "string" ? profile.name : null,
      template_key: "password_reset",
      payload: { resetUrl: passwordResetUrl(c.env, rawToken) },
      status: "pending",
    });
  } catch {
    console.error("[AfuCloud Auth] password reset could not be queued");
    return c.json({ error: "Could not send a reset email right now. Please try again shortly." }, 503);
  }

  return c.json(response, 202);
});

auth.post("/reset-password", rejectDeveloperCredential, requireCsrf, async (c) => {
  const payload = await c.req.json().catch(() => null);
  const body = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!token || token.length > 512) {
    return c.json({ error: "This reset link is not valid. Request a new one." }, 400);
  }
  if (password.length < 8) return c.json({ error: "Password must be at least 8 characters" }, 400);

  const db = createDbClient(c.env);
  let record: { id: string; user_id: string; expires_at: string; used_at: string | null } | null = null;
  try {
    record = await db.getPasswordResetToken(await hashToken(token));
  } catch {
    return c.json({ error: "Could not update the password right now. Please try again shortly." }, 503);
  }
  if (!record || record.used_at || Date.parse(record.expires_at) < Date.now()) {
    return c.json({ error: "This reset link has expired or was already used. Request a new one." }, 400);
  }

  const updated = await updatePasswordWithSupabase(c.env, record.user_id, password);
  if (!updated) {
    return c.json({ error: "Could not update the password right now. Please try again shortly." }, 502);
  }
  await db.markPasswordResetTokenUsed(record.id).catch(() => {
    console.error("[AfuCloud Auth] password reset link could not be closed");
  });
  // A reset ends every existing session: the old password may be in someone else's hands.
  await db.deleteRefreshTokensByUserId(record.user_id).catch(() => {
    console.error("[AfuCloud Auth] existing sessions could not be ended after a reset");
  });

  return c.json({ message: "Password updated. Sign in with your new password." });
});

auth.post("/confirm-email", rejectDeveloperCredential, requireCsrf, async (c) => {
  const payload = await c.req.json().catch(() => null);
  const body = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  const tokenHash = typeof body.tokenHash === "string" ? body.tokenHash.trim() : "";
  if (!/^[A-Za-z0-9._~-]{20,256}$/.test(tokenHash)) {
    return c.json({ error: "This confirmation link is invalid or expired. Request a new email." }, 400);
  }

  let authUser;
  try {
    authUser = await verifySignupEmailWithSupabase(c.env, tokenHash);
  } catch (error) {
    const authError = normalizedAuthError(error);
    console.warn("[AfuCloud Auth] email confirmation rejected", { status: authError.status, code: authError.code });
    if (authError.status === 429) {
      return c.json({ error: "Too many confirmation attempts. Wait a few minutes and try again." }, 429);
    }
    if ([400, 401, 403, 404].includes(authError.status ?? -1)) {
      return c.json({ error: "This confirmation link is invalid or expired. Request a new email." }, 400);
    }
    return c.json({ error: "We couldn't confirm your email right now. Please try again shortly." }, 503);
  }

  const db = createDbClient(c.env);
  try {
    const profile = await ensureAfuCloudProfile(db, authUser);
    // A confirmed account owns its organization too, whether or not it signed
    // in before confirming.
    await ensureAccountOrganization(db, authUser.id).catch(() => null);
    if (authUser.email_confirmed_at && profile.email_verified) {
      try {
        await enqueueEmailForUser(db, {
          eventKey: `account-welcome:${authUser.id}`,
          userId: authUser.id,
          template: "welcome",
        });
      } catch {
        console.error("[AfuCloud Email] welcome message could not be queued");
      }
    }
  } catch {
    // The Supabase token is one-time. Keep the confirmation successful and let
    // sign-in retry shared-profile provisioning if the database is unavailable.
    console.error("[AfuCloud Auth] shared profile setup deferred after email confirmation");
  }
  return c.json({ confirmed: true });
});

auth.post("/login", rejectDeveloperCredential, requireCsrf, async (c) => {
  const payload = await c.req.json().catch(() => null);
  const body = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  const { password } = body;
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email || typeof password !== "string") return c.json({ error: "email and password are required" }, 400);

  const verification = !isTurnstileEnforced(c.env)
    && (typeof body.turnstileToken !== "string" || body.turnstileToken.length === 0)
    ? "verified"
    : await verifyTurnstileToken(c.env, body.turnstileToken, "afu_login", c.req.header("CF-Connecting-IP"));
  if (verification !== "verified") {
    return c.json({
      error: verification === "unavailable"
        ? "Human verification is temporarily unavailable. Please try again shortly."
        : "Complete the Cloudflare human verification and try again.",
    }, verification === "unavailable" ? 503 : 403);
  }

  const db = createDbClient(c.env);
  let sharedAuthUser;
  try {
    sharedAuthUser = await signInWithSupabase(c.env, email, password);
  } catch (error) {
    const failure = loginFailure(error);
    const authError = normalizedAuthError(error);
    console.warn("[AfuCloud Auth] sign-in rejected", { status: authError.status, code: authError.code });
    return c.json({ error: failure.message }, failure.status);
  }
  if (!sharedAuthUser) return c.json({ error: "Invalid credentials" }, 401);
  const user = await ensureAfuCloudProfile(db, sharedAuthUser);
  // Accounts created before organizations existed get theirs on this sign-in.
  await ensureAccountOrganization(db, sharedAuthUser.id).catch(() => null);
  try {
    await recordAfuCloudSignIn(
      db,
      user,
      clientAddress({ ip: c.req.header("CF-Connecting-IP"), forwarded: c.req.header("X-Forwarded-For") }),
      c.req.header("User-Agent")?.slice(0, 255) ?? null,
      requestIpLocation(c.req.raw.cf),
      true,
    );
  } catch {
    console.error("[AfuCloud Auth] new sign-in notice could not be recorded");
  }
  const device = requestDevice(c);
  const rawRefresh = generateSecureToken();
  const session = await db.createRefreshToken({
    user_id: user.user_id,
    token_hash: await hashToken(rawRefresh),
    expires_at: refreshTokenExpiresAt(),
    ip: device.ip,
    user_agent: device.userAgent,
  });
  const accessToken = await signAccessToken(
    { userId: user.user_id, email: user.email, sessionId: session?.id },
    c.env,
  );
  await db.logActivity({ user_id: user.user_id, action: "login", resource: "user", resource_id: user.user_id });

  setDashboardCookies(c, accessToken, rawRefresh);
  return c.json({ user: responseUser(user) });
});

auth.post("/logout", rejectDeveloperCredential, requireCsrf, async (c) => {
  const refreshToken = getCookie(c, DASHBOARD_REFRESH_COOKIE);
  if (refreshToken) {
    const db = createDbClient(c.env);
    await db.deleteRefreshTokenByHash(await hashToken(refreshToken));
  }
  clearDashboardCookies(c);
  return c.json({ message: "Logged out" });
});

auth.post("/refresh", rejectDeveloperCredential, requireCsrf, async (c) => {
  const refreshToken = getCookie(c, DASHBOARD_REFRESH_COOKIE);
  if (!refreshToken) {
    clearDashboardCookies(c);
    return c.json({ error: "Dashboard session expired" }, 401);
  }

  const db = createDbClient(c.env);
  const record = await db.getRefreshToken(await hashToken(refreshToken));
  if (!record || new Date(record.expires_at) < new Date()) {
    clearDashboardCookies(c);
    return c.json({ error: "Invalid or expired dashboard session" }, 401);
  }
  const user = await db.getUserById(record.user_id);
  if (!user) {
    clearDashboardCookies(c);
    return c.json({ error: "User not found" }, 401);
  }

  const newRaw = generateSecureToken();
  await db.deleteRefreshToken(record.id);
  const session = await db.createRefreshToken({
    user_id: user.user_id,
    token_hash: await hashToken(newRaw),
    expires_at: refreshTokenExpiresAt(),
    ip: record.ip ?? requestDevice(c).ip,
    user_agent: record.user_agent ?? requestDevice(c).userAgent,
  });
  const accessToken = await signAccessToken(
    { userId: user.user_id, email: user.email, sessionId: session?.id },
    c.env,
  );

  setDashboardCookies(c, accessToken, newRaw);
  return c.json({ user: responseUser(user) });
});

auth.get("/me", requireDashboardSession, async (c) => {
  const db = createDbClient(c.env);
  const user = await db.getUserById(c.get("userId"));
  if (!user) return c.json({ error: "User not found" }, 404);
  return c.json(responseUser(user));
});

auth.patch("/me/update", requireDashboardSession, async (c) => {
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
  const db = createDbClient(c.env);
  const updates: Record<string, unknown> = { ...profileContactUpdates(body) };
  if (body.name != null) updates.name = body.name;
  if (body.avatar !== undefined) updates.avatar = body.avatar;
  if (body.username !== undefined) {
    const username = normalizeUsername(body.username);
    if (!username) return c.json({ error: "Enter a username." }, 400);
    // The current handle is accepted unchanged, including a platform-issued one.
    const current = await db.getUserById(c.get("userId"));
    if (!current) return c.json({ error: "User not found" }, 404);
    if (username !== current.username) {
      const invalid = usernameError(username);
      if (invalid) return c.json({ error: invalid }, 400);
      updates.username = username;
    }
  }
  if (Object.keys(updates).length === 0) return c.json({ error: "Nothing to update" }, 400);
  try {
    const user = await db.updateUser(c.get("userId"), updates);
    return c.json(responseUser(user));
  } catch (error) {
    if (updates.username && error instanceof Error && error.message.includes("HTTP 409")) {
      return c.json({ error: "That username is already taken." }, 409);
    }
    throw error;
  }
});

auth.patch("/me/password", requireDashboardSession, async (c) => {
  const { currentPassword, newPassword } = await c.req.json().catch(() => ({}));
  if (typeof currentPassword !== "string" || typeof newPassword !== "string") {
    return c.json({ error: "currentPassword and newPassword are required" }, 400);
  }
  if (newPassword.length < 8) return c.json({ error: "Password must be at least 8 characters" }, 400);

  const db = createDbClient(c.env);
  const user = await db.getUserById(c.get("userId"));
  if (!user) return c.json({ error: "User not found" }, 404);
  const authenticatedUser = await signInWithSupabase(c.env, user.email, currentPassword);
  if (!authenticatedUser) return c.json({ error: "Current password is incorrect" }, 401);
  const updated = await updatePasswordWithSupabase(c.env, user.user_id, newPassword);
  if (!updated) return c.json({ error: "Unable to update password right now" }, 502);
  return c.json({ message: "Password updated successfully" });
});

// GET /v1/dashboard/session/sign-ins — AfuCloud's own sign-in history for this account.
auth.get("/sign-ins", requireDashboardSession, async (c) => {
  const db = createDbClient(c.env);
  const rows = await db.getLoginIps(c.get("userId"), 10);
  const current = await currentSessionDevice(db, c.get("sessionId"));
  const requestIp = requestDevice(c).ip;
  return c.json({
    signIns: rows.map((row) => ({
      id: row.id,
      ip: row.ip,
      userAgent: row.user_agent,
      location: formatIpLocation({ city: row.location_city, country: row.location_country }),
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
      current: isCurrentSessionRow(row, current, requestIp),
    })),
  });
});

// DELETE /v1/dashboard/session/sign-ins/:id — ends every session on one device
// and forgets it. The device making the request keeps its own session.
auth.delete("/sign-ins/:id", requireDashboardSession, async (c) => {
  const id = c.req.param("id");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return c.json({ error: "Sign-in not found" }, 404);
  }
  const db = createDbClient(c.env);
  const userId = c.get("userId");
  const row = await db.getLoginIp(id, userId);
  if (!row) return c.json({ error: "Sign-in not found" }, 404);

  const current = await currentSessionDevice(db, c.get("sessionId"));
  if (isCurrentSessionRow(row, current, requestDevice(c).ip)) {
    return c.json({ error: "This is the device you are using. Sign out instead." }, 409);
  }

  await db.deleteRefreshTokensByDevice(userId, row.ip, row.user_agent ?? null);
  await db.deleteLoginIp(row.id);
  return c.json({ message: "Device signed out" });
});

export default auth;