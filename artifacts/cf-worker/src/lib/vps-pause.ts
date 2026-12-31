/**
 * Pausing a site that runs on AfuCloud's own server.
 *
 * The site's container keeps running: the runner on that server swaps the Caddy
 * route in front of it for one that serves the same paused page a
 * Cloudflare-hosted site answers with. A pause and a resume are therefore a file
 * write and a config reload, never a rebuild or a redeploy, so nothing the site
 * is running is lost and resuming needs no new deployment.
 */
import type { Env } from "../types";
import { runnerTarget } from "./build-dispatch";

async function callRunner(env: Env, path: "/pause" | "/resume", body: unknown): Promise<void> {
  const target = runnerTarget(env, "vps");
  if (!target) {
    throw new Error("AfuCloud's own server is not connected, so this site cannot be changed yet.");
  }
  const response = await fetch(`${target.url.replace(/\/+$/, "")}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${target.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(
      detail?.error || `AfuCloud's own server could not answer this request (${response.status}).`,
    );
  }
}

/** Answers every address of the site with the paused page, leaving its container running. */
export async function pauseVpsSite(env: Env, project: any, html: string): Promise<void> {
  await callRunner(env, "/pause", {
    projectName: project.provider_project_name,
    html,
  });
}

/** Points Caddy back at the site's container, so it serves again without a redeploy. */
export async function resumeVpsSite(env: Env, project: any): Promise<void> {
  await callRunner(env, "/resume", { projectName: project.provider_project_name });
}
