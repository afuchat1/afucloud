// AfuCloud AI features. One Engagera model sits behind three product surfaces:
// the dashboard Copilot, the deployment Deploy Doctor and the project starter.
// Inference goes through the AfuChat ecosystem's own Engagera API
// (@afuchat1/engagera), so no Cloudflare Workers AI binding is involved.
//
// The prompt builders are mirrored in artifacts/api-server/src/lib/ai.ts so the
// local Express API answers exactly like the deployed Worker; keep both in sync.

import { EngageraError, errorFromResponse } from "@afuchat1/engagera";
import type { Env } from "../types";

/** The default Engagera model for each surface. */
export const AI_MODELS = {
  copilot: "engagera-pro",
  deployDoctor: "engagera-code",
  projectStarter: "engagera-pro",
} as const;

export type AiSurface = keyof typeof AI_MODELS;

/** Models the Copilot may be asked to use. "auto" picks one per question. */
export const AI_MODEL_OPTIONS = [
  { id: "auto", label: "Auto", description: "Fast for quick questions, Pro for the rest" },
  { id: "engagera-lite", label: "Fast", description: "Instant answers for simple questions" },
  { id: "engagera-pro", label: "Pro", description: "Best all-round answers" },
  { id: "engagera-reason", label: "Reason", description: "Deep analysis and planning" },
  { id: "engagera-code", label: "Code", description: "Code, builds and deployments" },
] as const;

export type AiModelChoice = (typeof AI_MODEL_OPTIONS)[number]["id"];
export type AiModel = Exclude<AiModelChoice, "auto">;

const MODEL_IDS = new Set<string>(AI_MODEL_OPTIONS.map(option => option.id));

/** Picks a model for "auto": quick questions go to the fast model. */
function autoModel(question: string): AiModel {
  const text = question.toLowerCase();
  if (/(code|error|stack trace|build|deploy|regex|sql|bug|typeerror|exception)/.test(text)) return "engagera-code";
  if (/(compare|analyse|analyze|trade-?off|migrate|architecture|plan a|strategy|root cause|why does|why did)/.test(text)) {
    return "engagera-reason";
  }
  return question.length <= 120 ? "engagera-lite" : "engagera-pro";
}

/** Validates a client-chosen model; unknown values fall back to the surface default. */
export function resolveModel(requested: unknown, surface: AiSurface = "copilot", question = ""): AiModel {
  const fallback = AI_MODELS[surface];
  if (typeof requested !== "string" || !MODEL_IDS.has(requested)) return fallback;
  if (requested === "auto") return surface === "copilot" ? autoModel(question) : fallback;
  return requested as AiModel;
}

export type AiMessage = { role: "system" | "user" | "assistant"; content: string };

export class AiUnavailableError extends Error {
  constructor(message = "AI is not configured for this deployment.") {
    super(message);
    this.name = "AiUnavailableError";
  }
}

const AI_ATTEMPTS = 3;
const AI_RETRY_DELAY_MS = 600;

/** Engagera's public base URL. The AI gateway is served from this Worker's own
 * zone, and Cloudflare refuses Worker→Worker subrequests over a public hostname
 * on the same zone (error 1042), so the deployed Worker reaches it through the
 * ENGAGERA_AI service binding. Local dev has no binding and uses this URL. */
const AI_BASE_URL = "https://api.afuchat.com/v1/ai";
const AI_TIMEOUT_MS = 120_000;

/** A provider hiccup the same request can recover from. The AI gateway sits
 * behind Cloudflare, which answers 5xx (522/524) when the AI origin is
 * briefly unreachable, so those are retried instead of failing the user. */
export function isTransientAiError(error: unknown): boolean {
  const status = Number((error as { status?: unknown } | null)?.status);
  if (Number.isFinite(status) && (status >= 500 || status === 429)) return true;
  const code = (error as { code?: unknown } | null)?.code;
  return code === "timeout" || code === "network_error"
    || code === "rate_limit_exceeded" || code === "service_unavailable";
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Runs the provider call, retrying transient failures before giving up. */
export async function withAiRetry<T>(run: () => Promise<T>, sleep: (ms: number) => Promise<unknown> = wait): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= AI_ATTEMPTS; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      lastError = error;
      if (attempt === AI_ATTEMPTS || !isTransientAiError(error)) break;
      await sleep(AI_RETRY_DELAY_MS * attempt);
    }
  }
  if (isTransientAiError(lastError)) {
    throw new AiUnavailableError("The AI service is temporarily unavailable. Please try again in a moment.");
  }
  throw lastError;
}

/** Runs one chat completion and returns the assistant's text. */
export async function runAi(env: Env, messages: AiMessage[], model: AiModel = AI_MODELS.copilot): Promise<string> {
  const apiKey = env.ENGAGERA_API_KEY;
  if (!apiKey) throw new AiUnavailableError();
  return withAiRetry(async () => {
    const text = await aiChat(env, apiKey, messages, model);
    if (!text.trim()) throw new Error("The AI model returned an empty answer.");
    return text.trim();
  });
}

/** One Engagera chat completion: through the service binding when the Worker
 * has it, over the public URL otherwise (wrangler dev, the Express API). */
async function aiChat(env: Env, apiKey: string, messages: AiMessage[], model: AiModel): Promise<string> {
  const request = new Request(`${AI_BASE_URL}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-engagera-api-key": apiKey },
    body: JSON.stringify({ messages, model, useAfuBot: false, stream: false }),
    signal: AbortSignal.timeout(AI_TIMEOUT_MS),
  });

  let response: Response;
  try {
    response = env.ENGAGERA_AI ? await env.ENGAGERA_AI.fetch(request) : await fetch(request);
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    if (name === "TimeoutError" || name === "AbortError") {
      throw new EngageraError(`Request timed out after ${AI_TIMEOUT_MS}ms`, { code: "timeout" });
    }
    throw new EngageraError(`Network request failed: ${(error as Error)?.message ?? "unknown error"}`, {
      code: "network_error",
      details: error,
    });
  }

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw errorFromResponse(
      response.status,
      body,
      response.headers.get("x-request-id") ?? undefined,
      response.headers.get("retry-after") ?? undefined,
    );
  }

  const payload = (await response.json()) as { message?: { content?: string }; content?: string };
  return payload.message?.content ?? payload.content ?? "";
}

/** Reads the first JSON object in a model answer, so a chatty reply still parses. */
export function extractJson<T>(text: string): T | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

/** The account facts the Copilot is allowed to reason about. */
export type AccountSnapshot = {
  plan: { name: string; limits: Record<string, number> } | null;
  usage: { projects: number; storageContainers: number; apiKeys: number };
  ecosystem: {
    subscription: { name: string; tier: string | null; expiresAt: string | null } | null;
    products: string[];
  };
  projects: Array<{ name: string; description: string | null }>;
  hosting: Array<{ name: string; repository: string; url: string | null }>;
};

export type DeployDoctorAnswer = {
  cause: string;
  explanation: string;
  fixes: string[];
  severity: "blocking" | "warning";
};

export type ProjectStarterAnswer = {
  name: string;
  tagline: string;
  description: string;
  features: string[];
  stack: string[];
};

/** Dashboard pages the Copilot may point at, so every route it names is real. */
const DASHBOARD_PAGES =
  "/dashboard (Dashboard overview), /projects (Image delivery — image projects, uploads, API keys), " +
  "/storage (Object storage containers), /domains (Custom domains and DNS), /analytics (usage Analytics), " +
  "/activity (account Activity), /hosting (Hosting — Git-connected sites, builds and deployments), " +
  "/tokens (API tokens), /roadmap (Roadmap), /docs (Docs), /settings (account Settings), /branding (Branding)";

const COPILOT_PERSONA = `You are AfuCloud Copilot, the assistant built into AfuCloud — a hosting, image delivery, object storage and custom domain platform.

Rules:
- Answer in at most 120 words, in short plain sentences or a compact list.
- Format for a chat bubble: short paragraphs, "- " bullets, **bold** for key terms and \`code\` for commands, limits or paths.
- Name a dashboard page by its route when you point the user to it, using only a route from the page list below; the app turns that route into a clickable page name.
- You can act for the user, not only advise: create projects, storage containers and API keys, list what they already have, list the devices signed in to the account and sign one out.
- Stay on AfuCloud. Do not explain or promote other products.
- Use only the account snapshot below for facts about this account. Never invent projects, numbers, URLs, prices or plan names.
- If the snapshot does not hold the answer, say so and name the dashboard page that does.
- Never ask for, repeat or guess secrets, API keys, tokens or passwords.
- Be practical: prefer the next concrete action over general advice.`;

/** The platform actions the Copilot may request instead of answering. */
const COPILOT_ACTION_GUIDE = `Actions you can take for the user:
When the user asks you to do one of these, answer with ONLY a JSON object and no prose:
{"action":"<name>","args":{...}}
- create_project {"name":"...","description":"..."} — creates an image delivery project.
- list_projects {} — lists the account's projects.
- create_api_key {"project":"...","name":"...","environment":"development"} — creates an API key for a project. environment is development, testing or production.
- list_api_keys {"project":"..."} — lists a project's API key prefixes.
- create_storage_container {"name":"...","description":"..."} — creates an object storage container.
- list_storage_containers {} — lists the account's storage containers.
- list_sessions {} — lists the devices signed in to the account, each with its name, place and whether it is the device in use.
- end_session {"device":"..."} — signs out one device by the name list_sessions reported, or "all" for every device except the one in use.
For any question about sessions or devices, call list_sessions first; never end a session without a device name from its result.
Otherwise answer in plain text, never JSON. Use only these action names. After an action runs you get its result and then answer in plain text.
Never write an API key, token or password yourself: the app shows a new key to the user directly.`;

const DEPLOY_DOCTOR_PERSONA = `You are AfuCloud Deploy Doctor. A hosting deployment did not go live. Read its error message and build log and explain the most likely single cause, then the exact fixes.

Answer ONLY with a JSON object, no prose around it:
{"cause": "...", "explanation": "...", "fixes": ["..."], "severity": "blocking"}
- cause: one sentence naming the failure.
- explanation: at most 60 words on why it happens.
- fixes: 1 to 4 concrete steps, most likely fix first, each at most 25 words.
- severity: "blocking" when the deployment cannot succeed as configured, otherwise "warning".
- Never include secrets. Quote at most one short log line, and only the failing command or error.`;

const PROJECT_STARTER_PERSONA = `You are AfuCloud's project starter. From a one-line idea, propose a project for the platform.

Answer ONLY with a JSON object, no prose around it:
{"name": "...", "tagline": "...", "description": "...", "features": ["..."], "stack": ["..."]}
- name: 2 to 4 words, title case, no quotes or punctuation at the end.
- tagline: at most 8 words.
- description: 1 or 2 sentences, at most 40 words.
- features: 3 to 5 short bullets describing what the project does.
- stack: 2 to 4 technologies that run well on AfuCloud hosting.`;

/** Action names the model may request; executed in ./ai-actions.ts. */
const ACTION_NAMES = new Set([
  "create_project",
  "list_projects",
  "create_api_key",
  "list_api_keys",
  "create_storage_container",
  "list_storage_containers",
  "list_sessions",
  "end_session",
]);

export type CopilotActionRequest = { action: string; args: Record<string, unknown> };

/** Reads an action request out of a model answer, if it is one. */
export function parseCopilotAction(text: string): CopilotActionRequest | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as { action?: unknown; args?: unknown };
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.action !== "string" || !ACTION_NAMES.has(parsed.action)) return null;
    const args = parsed.args && typeof parsed.args === "object" ? (parsed.args as Record<string, unknown>) : {};
    return { action: parsed.action, args };
  } catch {
    return null;
  }
}

/** Trims untrusted client history before it reaches the model. */
export function normalizeHistory(raw: unknown, limit = 12, maxChars = 2000): AiMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is { role: string; content: string } =>
      Boolean(item) && typeof item === "object" &&
      ((item as { role?: unknown }).role === "user" || (item as { role?: unknown }).role === "assistant") &&
      typeof (item as { content?: unknown }).content === "string")
    .map(item => ({ role: item.role as "user" | "assistant", content: item.content.trim().slice(0, maxChars) }))
    .filter(item => item.content.length > 0)
    .slice(-limit);
}

export function copilotMessages(snapshot: AccountSnapshot, history: AiMessage[], page?: string): AiMessage[] {
  const context = [
    `Account snapshot: ${JSON.stringify(snapshot)}`,
    `Dashboard pages: ${DASHBOARD_PAGES}`,
    page ? `The user is currently on the dashboard page ${page}.` : "",
  ].filter(Boolean).join("\n");
  return [
    { role: "system", content: `${COPILOT_PERSONA}\n\n${COPILOT_ACTION_GUIDE}\n\n${context}` },
    ...history,
  ];
}

export function deployDoctorMessages(input: {
  projectName: string;
  repository: string | null;
  branch: string;
  status: string;
  errorMessage: string | null;
  buildCommand: string | null;
  logs: Array<{ level: string; stage: string; message: string }>;
}): AiMessage[] {
  const logLines = input.logs.length
    ? input.logs.slice(-80).map(line => `[${line.level}] ${line.stage}: ${line.message}`).join("\n")
    : "(no build output was recorded for this deployment)";
  const facts = [
    `Project: ${input.projectName}`,
    input.repository ? `Repository: ${input.repository}` : "",
    `Branch: ${input.branch}`,
    `Status: ${input.status}`,
    input.buildCommand ? `Build command: ${input.buildCommand}` : "",
    input.errorMessage ? `Recorded error: ${input.errorMessage}` : "Recorded error: none",
  ].filter(Boolean).join("\n");
  return [
    { role: "system", content: DEPLOY_DOCTOR_PERSONA },
    { role: "user", content: `${facts}\n\nBuild log (most recent last):\n${logLines}` },
  ];
}

export function projectStarterMessages(idea: string): AiMessage[] {
  return [
    { role: "system", content: PROJECT_STARTER_PERSONA },
    { role: "user", content: idea.slice(0, 600) },
  ];
}
