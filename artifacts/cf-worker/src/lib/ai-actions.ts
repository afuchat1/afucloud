// Platform actions the Copilot may take on the signed-in user's behalf.
//
// The Engagera chat API has no function calling, so actions travel as a JSON
// object the model may return instead of prose. The route executes the action
// server-side and feeds only a summary back to the model — a freshly created
// API key is returned to the browser for display and never sent to the model.
//
// Mirrored in artifacts/api-server/src/lib/ai-actions.ts; keep both in sync.

import { hashToken } from "./auth";
import { getOrganizationEntitlements } from "./billing";
import type { DbClient, Env } from "../types";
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
async function signedInDevices(db: DbClient, userId: string, sessionId?: string): Promise<SignedInDevice[]> {
  const rows = await db.getLoginIps(userId, 10);
  const current = sessionId ? await db.getRefreshTokenById(sessionId).catch(() => null) : null;
  return rows.map((row: any) => ({
    id: String(row.id),
    device: deviceName(row.user_agent ?? null),
    ip: String(row.ip ?? ""),
    userAgent: row.user_agent ?? null,
    location: [row.location_city, row.location_country].filter(Boolean).join(", ") || null,
    lastSeenAt: String(row.last_seen_at ?? ""),
    current: current
      ? row.ip === current.ip && (row.user_agent ?? null) === (current.user_agent ?? null)
      : false,
  }));
}

function describeDevice(device: SignedInDevice): string {
  const where = device.location ? ` — ${device.location}` : "";
  const when = device.current ? "this device" : `last seen ${device.lastSeenAt.slice(0, 10)}`;
  return `${device.device}${where} (${when})`;
}

async function findProject(db: DbClient, organizationId: string, reference: string) {
  const projects = await db.getProjects(organizationId);
  if (reference) {
    const needle = reference.toLowerCase();
    const match = projects.find((project: any) =>
      String(project.name ?? "").toLowerCase() === needle || String(project.slug ?? "") === reference);
    if (match) return match;
  }
  return !reference && projects.length === 1 ? projects[0] : null;
}

/** Runs one platform action for the user and describes what happened. */
export async function executeCopilotAction(
  request: CopilotActionRequest,
  ctx: { db: DbClient; env: Env; userId: string; organizationId: string; sessionId?: string },
): Promise<CopilotActionResult> {
  const { db, env, userId, organizationId, sessionId } = ctx;
  const args = request.args;

  switch (request.action) {
    case "create_project": {
      const name = text(args.name, 80);
      if (!name) return { ok: false, kind: "create_project", summary: "A project name is required." };
      const entitlements = await getOrganizationEntitlements(db, env, organizationId);
      const projects = await db.getProjects(organizationId);
      if (projects.length >= entitlements.tier.limits.projects) {
        return {
          ok: false,
          kind: "create_project",
          summary: `The ${entitlements.tier.name} plan allows ${entitlements.tier.limits.projects} projects and the account already has ${projects.length}. Upgrade or delete one first.`,
        };
      }
      const project = await db.createProject({
        name,
        slug: slugify(name),
        description: text(args.description, 300) || undefined,
        user_id: userId,
        organization_id: organizationId,
      });
      await db.logActivity({ user_id: userId, project_id: project.id, action: "create", resource: "project", resource_id: project.id });
      return {
        ok: true,
        kind: "create_project",
        summary: `Created the project "${project.name}".`,
        data: { id: project.id, name: project.name, page: `/projects/${project.id}` },
      };
    }

    case "list_projects": {
      const projects = await db.getProjects(organizationId);
      return {
        ok: true,
        kind: "list_projects",
        summary: projects.length
          ? `The account has ${projects.length} project(s): ${projects.slice(0, 20).map((project: any) => project.name).join(", ")}.`
          : "The account has no projects yet.",
        data: { projects: projects.slice(0, 20).map((project: any) => ({ id: project.id, name: project.name })) },
      };
    }

    case "create_api_key": {
      const project = await findProject(db, organizationId, text(args.project, 120));
      if (!project) {
        return {
          ok: false,
          kind: "create_api_key",
          summary: text(args.project, 120)
            ? `No project named "${text(args.project, 120)}" exists on this account.`
            : "Name the project the key should belong to.",
        };
      }
      const entitlements = await getOrganizationEntitlements(db, env, organizationId);
      const keyCount = await db.getApiKeyCountForOrganization(organizationId);
      if (keyCount >= entitlements.tier.limits.apiKeys) {
        return {
          ok: false,
          kind: "create_api_key",
          summary: `The ${entitlements.tier.name} plan allows ${entitlements.tier.limits.apiKeys} API keys and the account already has ${keyCount}.`,
        };
      }
      const envName = environment(args.environment);
      const keyName = text(args.name, 80) || "Copilot key";
      const envShort = envName === "production" ? "prod" : envName === "testing" ? "test" : "dev";
      const raw = `afu_${envShort}_${crypto.randomUUID().replace(/-/g, "")}`;
      const key = await db.createApiKey({
        project_id: project.id,
        name: keyName,
        environment: envName,
        prefix: raw.slice(0, 16),
        key_hash: await hashToken(raw),
        scopes: [],
      });
      await db.logActivity({ user_id: userId, project_id: project.id, action: "create", resource: "api_key", resource_id: key.id });
      return {
        ok: true,
        kind: "create_api_key",
        summary: `Created the ${envName} API key "${key.name}" (${key.prefix}) for the project "${project.name}". The key value is shown to the user in the app; it is never repeated in chat.`,
        secret: raw,
        data: {
          id: key.id,
          name: key.name,
          prefix: key.prefix,
          environment: envName,
          project: project.name,
          page: `/projects/${project.id}`,
        },
      };
    }

    case "list_api_keys": {
      const project = await findProject(db, organizationId, text(args.project, 120));
      if (!project) {
        return { ok: false, kind: "list_api_keys", summary: "Name the project whose API keys you want to list." };
      }
      const keys = await db.getApiKeys(project.id);
      return {
        ok: true,
        kind: "list_api_keys",
        summary: keys.length
          ? `The project "${project.name}" has ${keys.length} key(s): ${keys.map((key: any) => `${key.name} (${key.prefix}, ${key.environment})`).join(", ")}.`
          : `The project "${project.name}" has no API keys yet.`,
        data: {
          project: project.name,
          keys: keys.map((key: any) => ({ name: key.name, prefix: key.prefix, environment: key.environment })),
        },
      };
    }

    case "create_storage_container": {
      const name = text(args.name, 60);
      if (!name) return { ok: false, kind: "create_storage_container", summary: "A container name is required." };
      const entitlements = await getOrganizationEntitlements(db, env, organizationId);
      const containers = await db.getStorageContainers(organizationId);
      if (containers.length >= entitlements.tier.limits.storageContainers) {
        return {
          ok: false,
          kind: "create_storage_container",
          summary: `The ${entitlements.tier.name} plan allows ${entitlements.tier.limits.storageContainers} storage containers and the account already has ${containers.length}.`,
        };
      }
      const container = await db.createStorageContainer({
        organization_id: organizationId,
        user_id: userId,
        name,
        slug: slugify(name),
        description: text(args.description, 300) || null,
      });
      return {
        ok: true,
        kind: "create_storage_container",
        summary: `Created the storage container "${container.name}".`,
        data: { id: container.id, name: container.name, page: "/storage" },
      };
    }

    case "list_storage_containers": {
      const containers = await db.getStorageContainers(organizationId);
      return {
        ok: true,
        kind: "list_storage_containers",
        summary: containers.length
          ? `The account has ${containers.length} storage container(s): ${containers.slice(0, 20).map((container: any) => container.name).join(", ")}.`
          : "The account has no storage containers yet.",
        data: { containers: containers.slice(0, 20).map((container: any) => ({ id: container.id, name: container.name })) },
      };
    }

    case "list_sessions": {
      const devices = await signedInDevices(db, userId, sessionId);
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
      const devices = await signedInDevices(db, userId, sessionId);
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
        await db.deleteRefreshTokensByDevice(userId, target.ip, target.userAgent);
        await db.deleteLoginIp(target.id);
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
