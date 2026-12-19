export interface PagesLog {
  timestamp?: string;
  ts?: string;
  level?: string;
  message?: string;
  line?: string;
  stage?: string;
}

/**
 * Cloudflare returns build logs as `{ total, data: [{ ts, line }] }`, while
 * older responses were a bare array. Accept both and keep the raw entries.
 */
export function normalizePagesLogs(result: unknown): PagesLog[] {
  if (Array.isArray(result)) return result as PagesLog[];
  if (result && typeof result === "object") {
    const data = (result as { data?: unknown }).data;
    if (Array.isArray(data)) return data as PagesLog[];
  }
  return [];
}
