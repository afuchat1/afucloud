/**
 * A Next.js app may ship any of these config files, so the static-export check
 * reads them in order instead of assuming next.config.js.
 */
const NEXT_CONFIG_FILES = [
  "next.config.js",
  "next.config.mjs",
  "next.config.cjs",
  "next.config.ts",
  "next.config.mts",
];

/** Candidate config paths for a site root or one of its workspace folders. */
export function nextConfigPaths(rootDirectory: string): string[] {
  return NEXT_CONFIG_FILES.map((file) => (rootDirectory === "." ? file : `${rootDirectory}/${file}`));
}

/** True when a Next config opts into `output: 'export'`, the static site build. */
export function hasStaticExport(config: string | null): boolean {
  return Boolean(config && /output\s*:\s*["']export["']/.test(config));
}
