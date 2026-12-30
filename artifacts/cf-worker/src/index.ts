import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import type { Env } from "./types";
import { createDbClient } from "./lib/db";
import { sendTransactionalEmail } from "./lib/transactional-email";

import authRoutes from "./routes/auth";
import projectRoutes from "./routes/projects";
import imageRoutes from "./routes/images";
import apiKeyRoutes from "./routes/apikeys";
import tokenRoutes from "./routes/tokens";
import webhookRoutes from "./routes/webhooks";
import analyticsRoutes from "./routes/analytics";
import activityRoutes from "./routes/activity";
import storageRoutes from "./routes/storage";
import internalRoutes from "./routes/internal";
import domainRoutes from "./routes/domains";
import storageContainerRoutes from "./routes/storage-containers";
import domainRegistrationRoutes, { runDomainPaymentSweep } from "./routes/domain-registrations";
import billingRoutes from "./routes/billing";
import hostingRoutes from "./routes/hosting";
import organizationRoutes from "./routes/organizations";
import aiRoutes from "./routes/ai";
import { cloudflareRoutes, cloudflareDnsRoutes } from "./routes/cloudflare";
import { runScheduledEmailJobs } from "./lib/email-outbox";
import { runScheduledHostingJobs } from "./lib/hosting-jobs";
import { runCloudflareTokenKeepAlive } from "./lib/cloudflare-keepalive";
import { runProjectPlanSweep } from "./lib/project-plan-sweep";

const app = new Hono<{ Bindings: Env }>();

// ── Global middleware ─────────────────────────────────────────────────────────
app.use("*", logger());
app.use("*", secureHeaders());
const allowedOrigins = new Set([
  "https://afuchat.com",
  "https://www.afuchat.com",
]);

app.use(
  "*",
  cors({
    origin: (origin, c) => {
      if (!origin) return origin;
      const configured = new Set(
        (c.env.DASHBOARD_ALLOWED_ORIGINS ?? "").split(",").map((item: string) => item.trim()).filter(Boolean),
      );
      if (allowedOrigins.has(origin) || configured.has(origin)) return origin;
      try {
        const url = new URL(origin);
        if (url.protocol === "https:" && (url.hostname === "afuchat.com" || url.hostname.endsWith(".afuchat.com"))) return origin;
      } catch {}
      return null;
    },
    allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-Afu-CSRF", "X-Afu-Organization"],
    credentials: true,
    exposeHeaders: ["Content-Range", "X-AfuCloud-Request-Id"],
    maxAge: 86400,
  }),
);

// ── Request ID ────────────────────────────────────────────────────────────────
app.use("*", async (c, next) => {
  c.res.headers.set("X-AfuCloud-Request-Id", crypto.randomUUID());
  c.res.headers.set("X-AfuCloud-Version", "v1");
  await next();
});

// ── Health ────────────────────────────────────────────────────────────────────
app.get("/", (c) =>
  c.json({
    name: "AfuCloud API",
    status: "ok",
    version: "v1",
    health: "/healthz",
  }),
);

app.get("/healthz", (c) =>
  c.json({ status: "ok", timestamp: new Date().toISOString(), version: "v1" }),
);

// Keep the legacy /v1 API while adding the product-identifying
// /afucloud/v1 prefix required by the shared API routing architecture.
function mountApiRoutes(prefix: string) {
  app.route(`${prefix}/dashboard/session`, authRoutes);
  app.route(`${prefix}/projects`, projectRoutes);
  app.route(`${prefix}/analytics`, analyticsRoutes);
  app.route(`${prefix}/tokens`, tokenRoutes);
  app.route(`${prefix}/activity`, activityRoutes);
  app.route(`${prefix}/storage`, storageRoutes);
  app.route(`${prefix}/domains`, domainRoutes);
  app.route(`${prefix}/domains`, cloudflareDnsRoutes);
  app.route(`${prefix}/domains/registrations`, domainRegistrationRoutes);
  app.route(`${prefix}/cloudflare`, cloudflareRoutes);
  app.route(`${prefix}/billing`, billingRoutes);
  app.route(`${prefix}/hosting`, hostingRoutes);
  app.route(`${prefix}/organizations`, organizationRoutes);
  // /v1/ai/* on api.afuchat.com belongs to the Engagera API, so AfuCloud's own
  // AI surfaces live under /v1/assistant/*.
  app.route(`${prefix}/assistant`, aiRoutes);
  app.route(`${prefix}/storage-containers`, storageContainerRoutes);
  // Runner callbacks (transcoding); token-authenticated, never browser-facing.
  app.route(`${prefix}/internal`, internalRoutes);

  // Images: /{prefix}/projects/:projectId/images/*
  const imageApp = new Hono<{ Bindings: Env }>();
  imageApp.route("/:projectId/images", imageRoutes);
  app.route(`${prefix}/projects`, imageApp);

  // API Keys: /{prefix}/projects/:projectId/api-keys/*
  const apiKeyApp = new Hono<{ Bindings: Env }>();
  apiKeyApp.route("/:projectId/api-keys", apiKeyRoutes);
  app.route(`${prefix}/projects`, apiKeyApp);

  // Webhooks: /{prefix}/projects/:projectId/webhooks/*
  const webhookApp = new Hono<{ Bindings: Env }>();
  webhookApp.route("/:projectId/webhooks", webhookRoutes);
  app.route(`${prefix}/projects`, webhookApp);

  // Project analytics: /{prefix}/analytics/projects/:projectId
  app.route(`${prefix}/analytics`, analyticsRoutes);
}

mountApiRoutes("/v1");
mountApiRoutes("/afucloud/v1");

// ── 404 ───────────────────────────────────────────────────────────────────────
app.notFound((c) =>
  c.json(
    {
      error: "Not found",
      path: c.req.path,
      timestamp: new Date().toISOString(),
      api_version: "v1",
    },
    404,
  ),
);

// ── Error handler ─────────────────────────────────────────────────────────────
app.onError((err, c) => {
  console.error("[AfuCloud Worker Error]", err);
  return c.json(
    {
      error: "Internal server error",
      timestamp: new Date().toISOString(),
      api_version: "v1",
    },
    500,
  );
});

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx),
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    const db = createDbClient(env);
    // Reservations are reminded about and released once a day, not every five
    // minutes: the payment window is measured in days.
    const daily = controller.cron === "0 6 * * *";
    const jobs: Array<Promise<unknown>> = [
      runScheduledEmailJobs(controller.cron, env, db, sendTransactionalEmail),
      runScheduledHostingJobs(env, db),
      runCloudflareTokenKeepAlive(env, db),
    ];
    if (daily) {
      jobs.push(runDomainPaymentSweep(env, db));
      jobs.push(runProjectPlanSweep(env, db));
    }
    ctx.waitUntil(Promise.allSettled(jobs).then((results) => {
      if (results[0].status === "rejected") console.error("[AfuCloud Email] scheduled email work failed");
      if (results[1].status === "rejected") console.error("[AfuCloud Hosting] scheduled deployment work failed");
      if (results[2].status === "rejected") console.error("[AfuCloud Cloudflare] token keep-alive failed");
      if (results[3]?.status === "rejected") console.error("[AfuCloud Domains] reservation sweep failed");
      if (results[4]?.status === "rejected") console.error("[AfuCloud Plans] project pause sweep failed");
    }));
  },
};
