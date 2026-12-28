/**
 * The CDN worker serves images straight from the R2 bucket, so it never reads
 * the database and cannot tell whether a project is paused. Pausing therefore
 * leaves a small marker object next to the images, and the CDN refuses every
 * image whose project has one (see workers/afucloud-cdn). Resuming deletes it.
 *
 * A marker is only a convenience for the CDN: the database stays the source of
 * truth, so a failed write is logged and never fails the pause itself.
 */
import type { Env } from "../types";
import { getStorageClient } from "./storage";

/** Marker objects live beside the images, in a prefix no image key can use. */
export function pausedMarkerKey(projectId: string): string {
  return `paused/${projectId}.json`;
}

function markerUrl(env: Env, key: string): string {
  return `https://${env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET_NAME}/${key}`;
}

export async function setProjectPauseMarker(env: Env, projectId: string, paused: boolean): Promise<void> {
  if (!projectId) return;
  const url = markerUrl(env, pausedMarkerKey(projectId));
  try {
    // The client itself throws when the bucket is not configured, and that must
    // never fail the pause that is already stored in the database.
    const aws = getStorageClient(env);
    if (paused) {
      await aws.fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, pausedAt: new Date().toISOString() }),
      });
    } else {
      await aws.fetch(url, { method: "DELETE" });
    }
  } catch (error) {
    console.error("[AfuCloud CDN] pause marker update failed", { projectId, paused, error });
  }
}
