// Cloudflare scopes the hosting provider needs on a stored connection.
// Connections authorized before Pages support was added only hold zone and DNS
// scopes, which makes Cloudflare return an empty account list.
export const HOSTING_CLOUDFLARE_SCOPES = ["account-settings.read", "page.read", "page.write"] as const;

export function missingHostingScopes(scopes: readonly string[] | null | undefined): string[] {
  const granted = new Set(scopes ?? []);
  return HOSTING_CLOUDFLARE_SCOPES.filter(scope => !granted.has(scope));
}
