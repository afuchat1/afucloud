// Platform actions the Copilot may take inside the signed-in user's organization.
//
// The Engagera chat API has no function calling, so actions travel as a JSON
// object the model may return instead of prose. The route executes the action
// server-side and feeds only a summary back to the model — a freshly created
// API key is returned to the browser for display and never sent to the model.
//
// Mirrored in artifacts/cf-worker/src/lib/ai-actions.ts; keep both in sync.

import { and, count, desc, eq, ilike, sql } from "drizzle-orm";
import {
  apiKeysTable,
  db,
  loginIpsTable,
  projectsTable,
  refreshTokensTable,
  storageContainersTable,
} from "@workspace/db";
import { generateTokenWithPrefix } from "./auth";
import { getOrganizationBillingSummary } from "./billing";
import { AFUCLOUD_PLAN_LIMITS, AFUCLOUD_PLAN_NAMES } from "./ecosystem-plans";
import type { CopilotActionRequest } from "./ai";

export type CopilotActionResult = {
  ok: boolean;
  kind: string;
  /** Safe to send back to the model: never holds a secret. */
  summary: string;
  /** Shown once in the dashboard, never forwarded to the model. */
  secret?: string;
  data?: Record<string, unknown>;
};

function text(value: unknown, max = 80): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function slugify(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "item";
  return `${base}-${Math.random().toString(36).slice(2, 6)}`;
}

function environment(value: unknown): "development" | "testing" | "production" {
  return value === "production" || value === "testing" ? value : "development";
}

/** A short readable name for a browser's user agent. */
function deviceName(userAgent: string | null): string {
  if (!userAgent) return "Unknown device";
  const browser = /Edg\//.test(userAgent) ? "Edge"
    : /OPR\//.test(userAgent) ? "Opera"
    : /Chrome\//.test(userAgent) ? "Chrome"
    : /Firefox\//.test(userAgent) ? "Firefox"
    : /Safari\//.test(userAgent) ? "Safari"
    : "Browser";
  const platform = /Android/.test(userAgent) ? "Android"
    : /iPhone|iPad|iPod/.test(userAgent) ? "iOS"
    : /Windows/.test(userAgent) ? "Windows"
    : /Mac OS X/.test(userAgent) ? "macOS"
    : /Linux/.test(userAgent) ? "Linux"
    : "";
  return platform ? `${browser} on ${platform}` : browser;
}

type SignedInDevice = {
  id: string;
  device: string;
  ip: string;
  userAgent: string | null;
  location: string | null;
  lastSeenAt: string;
  current: boolean;
};

/** The devices signed in to the account, newest first, with the one in use flagged. */
async function signedInDevices(userId: string, sessionId?: string): Promise<SignedInDevice[]> {
  const rows = await db.select().from(loginIpsTable)
    .where(eq(loginIpsTable.userId, userId))
    .orderBy(desc(loginIpsTable.lastSeenAt))
    .limit(10);
  let current: { ip: string | null; userAgent: string | null } | null = null;
  if (sessionId) {
    const [session] = await db.select({ ip: refreshTokensTable.ip, userAgent: refreshTokensTable.userAgent })
      .from(refreshTokensTable).where(eq(refreshTokensTable.id, sessionId)).limit(1);
    current = session ?? null;
  }
  return rows.map(row => ({
    id: row.id,
    device: deviceName(row.userAgent),
    ip: row.ip,
    userAgent: row.userAgent,
    location: [row.locationCity, row.locationCountry].filter(Boolean).join(", ") || null,
    lastSeenAt: row.lastSeenAt.toISOString(),
    current: current ? row.ip === current.ip && (row.userAgent ?? null) === (current.userAgent ?? null) : false,
  }));
}

function describeDevice(device: SignedInDevice): string {
  const where = device.location ? ` — ${device.location}` : "";
  const when = device.current ? "this device" : `last seen ${device.lastSeenAt.slice(0, 10)}`;
  return `${device.device}${where} (${when})`;
}

/** Projects are looked up inside the organization, whoever created them. */
async function findProject(organizationId: string, reference: string) {
  if (reference) {
    const [byName] = await db.select().from(projectsTable)
      .where(and(eq(projectsTable.organizationId, organizationId), ilike(projectsTable.name, reference))).limit(1);
    if (byName) return byName;
    const [bySlug] = await db.select().from(projectsTable)
      .where(and(eq(projectsTable.organizationId, organizationId), eq(projectsTable.slug, reference))).limit(1);
    if (bySlug) return bySlug;
  }
  // One project and no name given: that is clearly the one meant.
  const projects = await db.select().from(projectsTable)
    .where(eq(projectsTable.organizationId, organizationId)).limit(2);
  return !reference && projects.length === 1 ? projects[0] : null;
}

/** API keys belong to a project, so they count toward the organization's plan. */
async function apiKeyCountForOrganization(organizationId: string): Promise<number> {
  const [row] = await db.select({ value: count() }).from(apiKeysTable)
    .innerJoin(projectsTable, eq(apiKeysTable.projectId, projectsTable.id))
    .where(eq(projectsTable.organizationId, organizationId));
  return Number(row?.value ?? 0);
}

/** The plan belongs to the organization the Copilot is acting inside. */
async function planUsage(organizationId: string) {
  const [summary, apiKeys] = await Promise.all([
    getOrganizationBillingSummary(organizationId),
    apiKeyCountForOrganization(organizationId),
  ]);
  return {
    tier: AFUCLOUD_PLAN_NAMES[summary.currentTier],
    limits: AFUCLOUD_PLAN_LIMITS[summary.currentTier],
    usage: { ...summary.usage, apiKeys },
  };
}

/** Runs one platform action inside the organization and describes what happened. */
export async function executeCopilotAction(
  request: CopilotActionRequest,
  ctx: { userId: string; organizationId: string; sessionId?: string },
): Promise<CopilotActionResult> {
  const { userId, organizationId, sessionId } = ctx;
  const args = request.args;

  switch (request.action) {
    case "create_project": {
      const name = text(args.name, 80);
      if (!name) return { ok: false, kind: "create_project", summary: "A project name is required." };
      const { tier, limits, usage } = await planUsage(organizationId);
      if (usage.projects >= limits.projects) {
        return {
          ok: false,
          kind: "create_project",
          summary: `The ${tier} plan allows ${limits.projects} projects and the account already has ${usage.projects}. Upgrade or delete one first.`,
        };
      }
      const [project] = await db.insert(projectsTable).values({
        organizationId,
        userId,
        name,
        slug: slugify(name),
        description: text(args.description, 300) || null,
      }).returning();
      return {
        ok: true,
        kind: "create_project",
        summary: `Created the project "${project.name}".`,
        data: { id: project.id, name: project.name, page: `/projects/${project.id}` },
      };
    }

    case "list_projects": {
      const projects = await db.select({ id: projectsTable.id, name: projectsTable.name })
        .from(projectsTable).where(eq(projectsTable.organizationId, organizationId)).limit(20);
      return {
        ok: true,
        kind: "list_projects",
        summary: projects.length
          ? `The account has ${projects.length} project(s): ${projects.map(project => project.name).join(", ")}.`
          : "The account has no projects yet.",
        data: { projects: projects.map(project => ({ id: project.id, name: project.name })) },
      };
    }

    case "create_api_key": {
      const project = await findProject(organizationId, text(args.project, 120));
      if (!project) {
        return {
          ok: false,
          kind: "create_api_key",
          summary: text(args.project, 120)
            ? `No project named "${text(args.project, 120)}" exists on this account.`
            : "Name the project the key should belong to.",
        };
      }
      const { tier, limits, usage } = await planUsage(organizationId);
      if (usage.apiKeys >= limits.apiKeys) {
        return {
          ok: false,
          kind: "create_api_key",
          summary: `The ${tier} plan allows ${limits.apiKeys} API keys and the account already has ${usage.apiKeys}.`,
        };
      }
      const env = environment(args.environment);
      const keyName = text(args.name, 80) || "Copilot key";
      const envPrefix = env === "production" ? "afu_prod" : env === "testing" ? "afu_test" : "afu_dev";
      const { raw, hashed, prefix } = generateTokenWithPrefix(envPrefix);
      const [key] = await db.insert(apiKeysTable).values({
        projectId: project.id,
        name: keyName,
        environment: env,
        prefix,
        keyHash: hashed,
        scopes: [],
      }).returning();
      return {
        ok: true,
        kind: "create_api_key",
        summary: `Created the ${env} API key "${key.name}" (${key.prefix}) for the project "${project.name}". The key value is shown to the user in the app; it is never repeated in chat.`,
        secret: raw,
        data: {
          id: key.id,
          name: key.name,
          prefix: key.prefix,
          environment: env,
          project: project.name,
          page: `/projects/${project.id}`,
        },
      };
    }

    case "list_api_keys": {
      const project = await findProject(organizationId, text(args.project, 120));
      if (!project) {
        return { ok: false, kind: "list_api_keys", summary: "Name the project whose API keys you want to list." };
      }
      const keys = await db.select({
        name: apiKeysTable.name,
        prefix: apiKeysTable.prefix,
        environment: apiKeysTable.environment,
      }).from(apiKeysTable).where(eq(apiKeysTable.projectId, project.id));
      return {
        ok: true,
        kind: "list_api_keys",
        summary: keys.length
          ? `The project "${project.name}" has ${keys.length} key(s): ${keys.map(key => `${key.name} (${key.prefix}, ${key.environment})`).join(", ")}.`
          : `The project "${project.name}" has no API keys yet.`,
        data: { project: project.name, keys },
      };
    }

    case "create_storage_container": {
      const name = text(args.name, 60);
      if (!name) return { ok: false, kind: "create_storage_container", summary: "A container name is required." };
      const { tier, limits, usage } = await planUsage(organizationId);
      if (usage.storageContainers >= limits.storageContainers) {
        return {
          ok: false,
          kind: "create_storage_container",
          summary: `The ${tier} plan allows ${limits.storageContainers} storage containers and the account already has ${usage.storageContainers}.`,
        };
      }
      const [container] = await db.insert(storageContainersTable).values({
        organizationId,
        userId,
        name,
        slug: slugify(name),
        description: text(args.description, 300) || null,
      }).returning();
      return {
        ok: true,
        kind: "create_storage_container",
        summary: `Created the storage container "${container.name}".`,
        data: { id: container.id, name: container.name, page: "/storage" },
      };
    }

    case "list_storage_containers": {
      const containers = await db.select({ id: storageContainersTable.id, name: storageContainersTable.name })
        .from(storageContainersTable).where(eq(storageContainersTable.organizationId, organizationId)).limit(20);
      return {
        ok: true,
        kind: "list_storage_containers",
        summary: containers.length
          ? `The account has ${containers.length} storage container(s): ${containers.map(container => container.name).join(", ")}.`
          : "The account has no storage containers yet.",
        data: { containers: containers.map(container => ({ id: container.id, name: container.name })) },
      };
    }

    case "list_sessions": {
      const devices = await signedInDevices(userId, sessionId);
      return {
        ok: true,
        kind: "list_sessions",
        summary: devices.length
          ? `${devices.length} device(s) are signed in: ${devices.map(describeDevice).join("; ")}.`
          : "No devices are signed in to this account.",
        data: { devices },
      };
    }

    case "end_session": {
      const reference = text(args.device, 80).toLowerCase();
      const devices = await signedInDevices(userId, sessionId);
      const others = devices.filter(device => !device.current);
      const everyOther = !reference || ["all", "every", "everything", "others", "other devices"].includes(reference);
      const targets = everyOther
        ? others
        : others.filter(device => device.id === reference || device.device.toLowerCase().includes(reference));

      if (targets.length === 0) {
        const matchedCurrent = !everyOther && devices.some(device => device.current
          && (device.id === reference || device.device.toLowerCase().includes(reference)));
        return {
          ok: false,
          kind: "end_session",
          summary: matchedCurrent
            ? "That is the device you are using. Sign out instead, or name another device."
            : others.length === 0
              ? "Only the device you are using is signed in, so there is nothing to end."
              : `No other device matches "${text(args.device, 80)}". Signed-in devices: ${others.map(describeDevice).join("; ")}.`,
        };
      }

      for (const target of targets) {
        await db.delete(refreshTokensTable).where(and(
          eq(refreshTokensTable.userId, userId),
          eq(refreshTokensTable.ip, target.ip),
          sql`${refreshTokensTable.userAgent} IS NOT DISTINCT FROM ${target.userAgent}`,
        ));
        await db.delete(loginIpsTable).where(eq(loginIpsTable.id, target.id));
      }

      const remaining = devices.length - targets.length;
      return {
        ok: true,
        kind: "end_session",
        summary: `Signed out ${targets.length} device(s): ${targets.map(device => device.device).join(", ")}. `
          + `${remaining} device(s) stay signed in.`,
        data: { ended: targets.map(device => device.device), page: "/activity" },
      };
    }

    default:
      return { ok: false, kind: request.action, summary: "That action is not supported." };
  }
}
