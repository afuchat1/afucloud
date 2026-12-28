import { Hono } from "hono";
import type { Env, AuthVariables } from "../types";
import { generateDownloadUrl } from "../lib/storage";
import { createDbClient } from "../lib/db";

const storage = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

/**
 * Image keys are `{userId}/{projectId}/{imageId}.{ext}`; container objects live
 * under `containers/…` and are not part of a project.
 */
function imageProjectIdFromKey(key: string): string | null {
  const segments = key.split("/");
  if (segments.length < 3 || segments[0] === "containers") return null;
  return segments[1] || null;
}

// GET /v1/storage/:key — redirect to a pre-signed download URL
// Public endpoint: the key itself is the access control (opaque storage keys)
storage.get("/:key{.+}", async (c) => {
  const key = c.req.param("key");
  // A paused project serves nothing, and this redirect would otherwise hand out
  // a signed URL that skips the CDN's own pause check.
  const projectId = imageProjectIdFromKey(key);
  if (projectId) {
    const project = await createDbClient(c.env).getProjectAccess(projectId).catch(() => null);
    if (project?.paused_at) {
      return c.json({
        error: "This project is paused, so its images are not served. Resume it from the dashboard.",
        projectPaused: true,
      }, 402);
    }
  }
  try {
    const url = await generateDownloadUrl(key, c.env, 3600);
    return new Response(null, {
      status: 302,
      headers: {
        Location: url,
        "Cache-Control": "private, no-store, max-age=0",
      },
    });
  } catch {
    return c.json({ error: "Object not found" }, 404);
  }
});

export default storage;
