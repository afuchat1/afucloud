/**
 * Moving a site that already exists onto AfuCloud's own server.
 *
 * A project's provider is chosen when the site is created, so a site that was
 * published to Cloudflare has to be moved rather than recreated: it keeps its
 * repository, build settings, custom domains and address, and the next
 * deployment runs in a Docker container behind Caddy on the server AfuCloud
 * owns instead of being uploaded to the provider.
 *
 * Only the runtimes that server can host may be moved, and only while the site
 * is active — a paused site is not serving anywhere, so moving it would only
 * hide which host it belongs to.
 */

/** The host a site can be moved to. Cloudflare stays the default for new sites. */
export type MoveTarget = "vps";

/** A move the site's current state does not allow, reported to the dashboard. */
export class MoveRejected extends Error {
  constructor(message: string, readonly status = 422) {
    super(message);
  }
}

/**
 * The provider a request asks to move the site to, or null when it asks for
 * nothing new. Throws MoveRejected with the reason a move cannot happen.
 */
export function planProviderMove(
  project: { provider: string; runtime: string; paused_at: string | null },
  requested: unknown,
): MoveTarget | null {
  if (requested === undefined || requested === project.provider) return null;
  if (requested !== "vps") {
    throw new MoveRejected("A site can only be moved to AfuCloud's own server.", 400);
  }
  if (project.paused_at) {
    throw new MoveRejected("Resume this site before moving it to another host.", 409);
  }
  if (project.runtime !== "static" && project.runtime !== "node") {
    throw new MoveRejected(
      "Only static sites and Node.js applications can run on AfuCloud's own server.",
    );
  }
  return "vps";
}
