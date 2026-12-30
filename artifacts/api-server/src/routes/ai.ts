import { Router, type IRouter, type Response } from "express";
import { and, count, desc, eq } from "drizzle-orm";
import {
  apiKeysTable,
  db,
  hostingDeploymentLogsTable,
  hostingDeploymentsTable,
  hostingProjectsTable,
  projectsTable,
  storageContainersTable,
} from "@workspace/db";
import { platformSiteUrl } from "@workspace/hosting-core";
import { requireAccountAuth, requireAuth, type AuthRequest } from "../middlewares/requireAuth";
import { getOrganizationBillingSummary } from "../lib/billing";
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

const router: IRouter = Router();

function aiFailure(res: Response, error: unknown): void {
  if (error instanceof AiUnavailableError) {
    res.status(503).json({ error: error.message });
    return;
  }
  const message = error instanceof Error ? error.message : "The AI request failed.";
  console.error("[ai]", message);
  res.status(502).json({ error: message });
}

/** Organization facts the Copilot may use; every lookup soft-fails so a missing
 * table never takes the assistant down. */
async function buildSnapshot(organizationId: string): Promise<AccountSnapshot> {
  const [summary, projects, containers, apiKeyCounts, hosting] = await Promise.all([
    getOrganizationBillingSummary(organizationId).catch(() => null),
    db.select({ name: projectsTable.name, description: projectsTable.description })
      .from(projectsTable).where(eq(projectsTable.organizationId, organizationId)).catch(() => []),
    db.select({ id: storageContainersTable.id })
      .from(storageContainersTable).where(eq(storageContainersTable.organizationId, organizationId)).catch(() => []),
    db.select({ value: count() }).from(apiKeysTable)
      .innerJoin(projectsTable, eq(apiKeysTable.projectId, projectsTable.id))
      .where(eq(projectsTable.organizationId, organizationId)).catch(() => []),
    db.select({
      name: hostingProjectsTable.name,
      repository: hostingProjectsTable.repositoryFullName,
      providerProjectName: hostingProjectsTable.providerProjectName,
      platformHostname: hostingProjectsTable.platformHostname,
    }).from(hostingProjectsTable).where(eq(hostingProjectsTable.organizationId, organizationId)).limit(12).catch(() => []),
  ]);

  return {
    plan: summary ? { name: summary.currentTier, limits: {} } : null,
    usage: {
      projects: projects.length,
      storageContainers: containers.length,
      apiKeys: Number(apiKeyCounts[0]?.value ?? 0),
    },
    ecosystem: {
      subscription: summary?.ecosystem?.subscription
        ? {
            name: summary.ecosystem.subscription.name,
            tier: summary.ecosystem.subscription.tier,
            expiresAt: summary.ecosystem.subscription.expiresAt,
          }
        : null,
      products: (summary?.ecosystem?.products ?? []).map(product => product.name),
    },
    projects: projects.slice(0, 12).map(project => ({ name: project.name, description: project.description ?? null })),
    hosting: hosting.map(project => ({
      name: project.name,
      repository: project.repository,
      url: project.platformHostname
        ? `https://${project.platformHostname}`
        : project.providerProjectName
          ? platformSiteUrl(project.providerProjectName)
          : null,
    })),
  };
}

// POST /v1/assistant/copilot — dashboard assistant.
router.post("/v1/assistant/copilot", requireAuth, requireAccountAuth, async (req: AuthRequest, res): Promise<void> => {
  const history = normalizeHistory(req.body?.messages);
  if (history.length === 0 || history[history.length - 1].role !== "user") {
    res.status(400).json({ error: "A user message is required." });
    return;
  }
  const page = typeof req.body?.page === "string" ? req.body.page.slice(0, 120) : undefined;
  const question = history[history.length - 1].content;
  const model = resolveModel(req.body?.model, "copilot", question);
  try {
    const snapshot = await buildSnapshot(req.organizationId!);
    const messages: AiMessage[] = copilotMessages(snapshot, history, page);
    // The model may answer, or ask for one platform action at a time. Its
    // result comes back as a summary only, so secrets stay in the app.
    let action: CopilotActionResult | null = null;
    for (let step = 0; step < 2; step += 1) {
      const text = await runAi(messages, model);
      const request = parseCopilotAction(text);
      if (!request) {
        res.json({ reply: text, model, action });
        return;
      }
      action = await executeCopilotAction(request, {
        userId: req.userId!,
        organizationId: req.organizationId!,
        sessionId: req.sessionId,
      });
      messages.push(
        { role: "assistant", content: text },
        { role: "user", content: `Result of ${request.action}: ${action.summary}` },
      );
    }
    const reply = await runAi([
      ...messages,
      { role: "user", content: "Answer the user now in plain text. Do not request another action." },
    ], model);
    res.json({ reply, model, action });
  } catch (error) {
    aiFailure(res, error);
  }
});

// POST /v1/assistant/deploy-doctor — explains a failed deployment from its build log.
router.post("/v1/assistant/deploy-doctor", requireAuth, requireAccountAuth, async (req: AuthRequest, res): Promise<void> => {
  const deploymentId = typeof req.body?.deploymentId === "string" ? req.body.deploymentId : "";
  if (!deploymentId) {
    res.status(400).json({ error: "deploymentId is required." });
    return;
  }

  const [deployment] = await db.select().from(hostingDeploymentsTable)
    .where(and(
      eq(hostingDeploymentsTable.id, deploymentId),
      eq(hostingDeploymentsTable.organizationId, req.organizationId!),
    ))
    .limit(1);
  if (!deployment) {
    res.status(404).json({ error: "Deployment not found." });
    return;
  }
  const [project] = await db.select().from(hostingProjectsTable)
    .where(and(
      eq(hostingProjectsTable.id, deployment.projectId),
      eq(hostingProjectsTable.organizationId, req.organizationId!),
    )).limit(1);
  if (!project) {
    res.status(404).json({ error: "Hosting project not found." });
    return;
  }
  const logs = await db.select({
    level: hostingDeploymentLogsTable.level,
    stage: hostingDeploymentLogsTable.stage,
    message: hostingDeploymentLogsTable.message,
  }).from(hostingDeploymentLogsTable)
    .where(eq(hostingDeploymentLogsTable.deploymentId, deployment.id))
    .orderBy(desc(hostingDeploymentLogsTable.sequence))
    .limit(80)
    .catch(() => []);

  try {
    const text = await runAi(deployDoctorMessages({
      projectName: project.name,
      repository: project.repositoryFullName,
      branch: deployment.branch,
      status: deployment.status,
      errorMessage: deployment.errorMessage ?? null,
      buildCommand: project.buildCommand ?? null,
      logs: logs.reverse(),
    }), AI_MODELS.deployDoctor);
    const answer = extractJson<DeployDoctorAnswer>(text);
    res.json({
      model: AI_MODELS.deployDoctor,
      cause: answer?.cause ?? null,
      explanation: answer?.explanation ?? text,
      fixes: Array.isArray(answer?.fixes) ? answer.fixes.slice(0, 4).map(String) : [],
      severity: answer?.severity === "warning" ? "warning" : "blocking",
    });
  } catch (error) {
    aiFailure(res, error);
  }
});

// POST /v1/assistant/project-starter — turns one line into a project draft.
router.post("/v1/assistant/project-starter", requireAuth, requireAccountAuth, async (req: AuthRequest, res): Promise<void> => {
  const idea = typeof req.body?.idea === "string" ? req.body.idea.trim() : "";
  if (idea.length < 4) {
    res.status(400).json({ error: "Describe the project in a few words." });
    return;
  }
  try {
    const text = await runAi(projectStarterMessages(idea), AI_MODELS.projectStarter);
    const answer = extractJson<ProjectStarterAnswer>(text);
    if (!answer?.name) {
      res.status(502).json({ error: "The AI could not draft that project. Try rephrasing the idea." });
      return;
    }
    res.json({
      model: AI_MODELS.projectStarter,
      name: String(answer.name).slice(0, 80),
      tagline: String(answer.tagline ?? "").slice(0, 120),
      description: String(answer.description ?? "").slice(0, 400),
      features: Array.isArray(answer.features) ? answer.features.slice(0, 5).map(String) : [],
      stack: Array.isArray(answer.stack) ? answer.stack.slice(0, 4).map(String) : [],
    });
  } catch (error) {
    aiFailure(res, error);
  }
});

export default router;
