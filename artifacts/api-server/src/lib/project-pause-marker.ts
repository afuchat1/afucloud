/**
 * Dev mirror of the Worker's CDN pause marker.
 *
 * The CDN worker serves images straight from the bucket and never reads the
 * database, so a paused project is marked beside its images and the CDN refuses
 * every image whose project has a marker. Resuming removes it.
 */
import { deleteObject, putDevObject } from "./storage";

/** Marker objects live beside the images, in a prefix no image key can use. */
export function pausedMarkerKey(projectId: string): string {
  return `paused/${projectId}.json`;
}

export async function setProjectPauseMarker(projectId: string, paused: boolean): Promise<void> {
  if (!projectId) return;
  // A resume that leaves the marker behind keeps every image of the project
  // blocked, so a failed write is tried once more before it is given up on.
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      if (paused) {
        await putDevObject(
          pausedMarkerKey(projectId),
          Buffer.from(JSON.stringify({ projectId, pausedAt: new Date().toISOString() })),
        );
      } else {
        await deleteObject(pausedMarkerKey(projectId));
      }
      return;
    } catch (error) {
      // The pause is stored in the database already; a missing marker only means
      // the CDN keeps serving until the next attempt.
      console.error("[AfuCloud CDN] pause marker update failed", { projectId, paused, attempt, error });
    }
  }
}
