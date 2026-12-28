import { Hono, type Context } from "hono";
import type { AuthVariables, DbClient, Env } from "../types";
import { createDbClient } from "../lib/db";
import { getOrganizationEntitlements } from "../lib/billing";
import {
  AI_MODELS,
  AiUnavailableError,
  copilotMessages,
  deployDoctorMessages,
  extractJson,
  normalizeHistory,
  parseCopilotAction,
  projectStarterMessages,
  resolveModel,
  runAi,
  type AccountSnapshot,
  type AiMessage,
  type DeployDoctorAnswer,
  type ProjectStarterAnswer,
} from "../lib/ai";
import { executeCopilotAction, type CopilotActionResult } from "../lib/ai-actions";
import { platformSiteUrl } from "@workspace/hosting-core";
import { requireAccountAuth, requireAuth } from "../middleware/auth";

const ai = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
ai.use("*", requireAuth, requireAccountAuth);

function aiFailure(c: Context<{ Bindings: Env; Variables: AuthVariables }>, error: unknown) {
  if (error instanceof AiUnavailableError) {
    return c.json({ error: error.message }, 503);
  }
  const message = error instanceof Error ? error.message : "The AI request failed.";
  console.error("[ai]", message);
  return c.json({ error: message }, 502);
}

/** Account facts the Copilot may use; every lookup soft-fails so a missing
 * table never takes the assistant down. */
async function buildSnapshot(
  db: DbClient,
  env: Env,
  organizationId: string,
): Promise<AccountSnapshot> {
  const [entitlements, projects, containers, apiKeys, hosting] = await Promise.all([
    getOrganizationEntitlements(db, env, organizationId).catch(() => null),
    db.getProjects(organizationId).catch(() => [] as any[]),
    db.getStorageContainers(organizationId).catch(() => [] as any[]),
    db.getApiKeyCountForOrganization(organizationId).catch(() => 0),
    db.getHostingProjects(organizationId).catch(() => [] as any[]),
  ]);

  return {
    plan: entitlements
      ? { name: entitlements.tier.name, limits: entitlements.tier.limits as unknown as Record<string, number> }
      : null,
    usage: {
      projects: projects.length,
      storageContainers: containers.length,
      apiKeys,
    },
    ecosystem: {
      subscription: entitlements?.ecosystem?.subscription ?? null,
      products: (entitlements?.ecosystem?.products ?? []).map((product: { name: string }) => product.name),
    },
    projects: projects.slice(0, 12).map((project: any) => ({
      name: project.name,
      description: project.description ?? null,
    })),
    hosting: hosting.slice(0, 12).map((project: any) => ({
      name: project.name,
      repository: project.repository_full_name,
      url: project.platform_hostname
        ? `https://${project.platform_hostname}`
        : project.provider_project_name
          ? platformSiteUrl(project.provider_project_name)
          : null,
    })),
  };
}

// POST /v1/assistant/copilot — dashboard assistant.
ai.post("/copilot", async c => {
  const body = await c.req.json().catch(() => ({} as any));
  const history = normalizeHistory(body?.messages);
  if (history.length === 0 || history[history.length - 1].role !== "user") {
    return c.json({ error: "A user message is required." }, 400);
  }
  const db = createDbClient(c.env);
  const snapshot = await buildSnapshot(db, c.env, c.get("organizationId")!);
  const page = typeof body?.page === "string" ? body.page.slice(0, 120) : undefined;
  const model = resolveModel(body?.model, "copilot", history[history.length - 1].content);
  try {
    const messages: AiMessage[] = copilotMessages(snapshot, history, page);
    // The model may answer, or ask for one platform action at a time. Its
    // result comes back as a summary only, so secrets stay in the app.
    let action: CopilotActionResult | null = null;
    for (let step = 0; step < 2; step += 1) {
      const text = await runAi(c.env, messages, model);
      const request = parseCopilotAction(text);
      if (!request) {
        return c.json({ reply: text, model, action });
      }
      action = await executeCopilotAction(request, {
        db,
        env: c.env,
        userId: c.get("userId"),
        organizationId: c.get("organizationId")!,
        sessionId: c.get("sessionId"),
      });
      messages.push(
        { role: "assistant", content: text },
        { role: "user", content: `Result of ${request.action}: ${action.summary}` },
      );
    }
    const reply = await runAi(c.env, [
      ...messages,
      { role: "user", content: "Answer the user now in plain text. Do not request another action." },
    ], model);
    return c.json({ reply, model, action });
  } catch (error) {
    return aiFailure(c, error);
  }
});

// POST /v1/assistant/deploy-doctor — explains a failed deployment from its build log.
ai.post("/deploy-doctor", async c => {
  const body = await c.req.json().catch(() => ({} as any));
  const deploymentId = typeof body?.deploymentId === "string" ? body.deploymentId : "";
  if (!deploymentId) return c.json({ error: "deploymentId is required." }, 400);

  const db = createDbClient(c.env);
  const organizationId = c.get("organizationId")!;
  const deployment = await db.getHostingDeployment(deploymentId, organizationId);
  if (!deployment) return c.json({ error: "Deployment not found." }, 404);
  const project = await db.getHostingProject(deployment.project_id, organizationId);
  if (!project) return c.json({ error: "Hosting project not found." }, 404);

  const logs = await db.getHostingDeploymentLogs(deployment.id).catch(() => [] as any[]);
  try {
    const text = await runAi(c.env, deployDoctorMessages({
      projectName: project.name,
      repository: project.repository_full_name ?? null,
      branch: deployment.branch,
      status: deployment.status,
      errorMessage: deployment.error_message ?? null,
      buildCommand: project.build_command ?? null,
      logs: logs.map((log: any) => ({ level: log.level, stage: log.stage, message: log.message })),
    }), AI_MODELS.deployDoctor);
    const answer = extractJson<DeployDoctorAnswer>(text);
    return c.json({
      model: AI_MODELS.deployDoctor,
      cause: answer?.cause ?? null,
      explanation: answer?.explanation ?? text,
      fixes: Array.isArray(answer?.fixes) ? answer!.fixes.slice(0, 4).map(String) : [],
      severity: answer?.severity === "warning" ? "warning" : "blocking",
    });
  } catch (error) {
    return aiFailure(c, error);
  }
});

// POST /v1/assistant/project-starter — turns one line into a project draft.
ai.post("/project-starter", async c => {
  const body = await c.req.json().catch(() => ({} as any));
  const idea = typeof body?.idea === "string" ? body.idea.trim() : "";
  if (idea.length < 4) return c.json({ error: "Describe the project in a few words." }, 400);

  try {
    const text = await runAi(c.env, projectStarterMessages(idea), AI_MODELS.projectStarter);
    const answer = extractJson<ProjectStarterAnswer>(text);
    if (!answer?.name) {
      return c.json({ error: "The AI could not draft that project. Try rephrasing the idea." }, 502);
    }
    return c.json({
      model: AI_MODELS.projectStarter,
      name: String(answer.name).slice(0, 80),
      tagline: String(answer.tagline ?? "").slice(0, 120),
      description: String(answer.description ?? "").slice(0, 400),
      features: Array.isArray(answer.features) ? answer.features.slice(0, 5).map(String) : [],
      stack: Array.isArray(answer.stack) ? answer.stack.slice(0, 4).map(String) : [],
    });
  } catch (error) {
    return aiFailure(c, error);
  }
});

export default ai;
