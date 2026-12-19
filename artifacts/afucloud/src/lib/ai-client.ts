import { API_BASE } from '@/lib/api-base';
import { customFetchResponse } from '@workspace/api-client-react';
import { organizationHeaders } from '@/lib/active-organization';

export type CopilotMessage = { role: 'user' | 'assistant'; content: string };

/** "auto" lets the server pick fast or pro per question. */
export type CopilotModel = 'auto' | 'engagera-lite' | 'engagera-pro' | 'engagera-reason' | 'engagera-code';

/** A platform action the Copilot ran. A new API key arrives here, once. */
export type CopilotAction = {
  kind: string;
  summary: string;
  secret?: string;
  data?: Record<string, unknown>;
};

export type CopilotReply = { reply: string; model: string; action: CopilotAction | null };

export type DeployDiagnosis = {
  cause: string | null;
  explanation: string;
  fixes: string[];
  severity: 'blocking' | 'warning';
  model: string;
};

export type ProjectDraft = {
  name: string;
  tagline: string;
  description: string;
  features: string[];
  stack: string[];
  model: string;
};

async function aiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await customFetchResponse(`${API_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...organizationHeaders(),
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

export function askCopilot(
  messages: CopilotMessage[],
  page?: string,
  model?: CopilotModel,
): Promise<CopilotReply> {
  return aiPost<CopilotReply>('/v1/assistant/copilot', { messages, page, model });
}

export function diagnoseDeployment(deploymentId: string): Promise<DeployDiagnosis> {
  return aiPost<DeployDiagnosis>('/v1/assistant/deploy-doctor', { deploymentId });
}

export function draftProject(idea: string): Promise<ProjectDraft> {
  return aiPost<ProjectDraft>('/v1/assistant/project-starter', { idea });
}
