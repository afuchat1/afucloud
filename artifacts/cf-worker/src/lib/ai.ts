// AfuCloud AI features. One Engagera model sits behind three product surfaces:
// the dashboard Copilot, the deployment Deploy Doctor and the project starter.
// Inference goes through the AfuChat ecosystem's own Engagera API
// (@afuchat1/engagera), so no Cloudflare Workers AI binding is involved.
//
// The prompt builders are mirrored in artifacts/api-server/src/lib/ai.ts so the
// local Express API answers exactly like the deployed Worker; keep both in sync.

import Engagera from "@afuchat1/engagera";
import type { Env } from "../types";

/** The strongest Engagera model for each surface. */
export const AI_MODELS = {
  copilot: "engagera-pro",
  deployDoctor: "engagera-code",
  projectStarter: "engagera-pro",
} as const;

export type AiSurface = keyof typeof AI_MODELS;

export type AiMessage = { role: "system" | "user" | "assistant"; content: string };

export class AiUnavailableError extends Error {
  constructor(message = "AI is not configured for this deployment.") {
    super(message);
    this.name = "AiUnavailableError";
  }
}

/** Runs one chat completion and returns the assistant's text. */
export async function runAi(env: Env, messages: AiMessage[], surface: AiSurface = "copilot"): Promise<string> {
  const apiKey = env.ENGAGERA_API_KEY;
  if (!apiKey) throw new AiUnavailableError();
  const client = new Engagera({ apiKey });
  const reply = await client.chat.create({ messages, model: AI_MODELS[surface] });
  const text = reply.content ?? "";
  if (!text.trim()) throw new Error("The AI model returned an empty answer.");
  return text.trim();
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
- Stay on AfuCloud. Do not explain or promote other products.
- Use only the account snapshot below for facts about this account. Never invent projects, numbers, URLs, prices or plan names.
- If the snapshot does not hold the answer, say so and name the dashboard page that does.
- Never ask for, repeat or guess secrets, API keys, tokens or passwords.
- Be practical: prefer the next concrete action over general advice.`;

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
    { role: "system", content: `${COPILOT_PERSONA}\n\n${context}` },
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
