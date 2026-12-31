import {
  listGitHubRepositoryDirectory,
  readGitHubRepositoryFile,
} from "@workspace/hosting-core";

export type Framework =
  | "auto"
  | "static"
  | "vite"
  | "react"
  | "vue"
  | "angular"
  | "nextjs"
  | "tanstack-start";

/**
 * How a site is served. A static site is uploaded to Cloudflare Pages; a Worker
 * site renders on the server and is deployed as a Cloudflare Worker.
 */
export type Runtime = "static" | "worker";

/** The package manager a repository's lockfile asks for. */
export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

export interface BuildPlan {
  framework: Framework;
  runtime: Runtime;
  installCommand: string | null;
  buildCommand: string | null;
  outputDirectory: string | null;
  /** The workspace folder the app builds from, or null when it is the root. */
  directory: string | null;
}

/**
 * Frameworks that render on the server. Their build produces no folder of static
 * files to upload, so the site runs as an application instead: a Cloudflare
 * Worker on the edge, a Node.js container on AfuCloud's own server. Next.js is
 * one of them: it is built and deployed through its own server bundle, whether
 * or not its config opts into `output: 'export'`.
 */
export function isServerRenderedFramework(framework: Framework): boolean {
  return framework === "nextjs" || framework === "tanstack-start";
}

/**
 * A framework that renders on the server cannot be published as static files:
 * its build has no index.html to upload, so the runtime follows the framework
 * that was detected.
 */
export function runtimeForFramework(framework: Framework): Runtime {
  return isServerRenderedFramework(framework) ? "worker" : "static";
}

/**
 * Cloudflare Pages publishes the repository as-is when a project has no build
 * command, which serves raw framework source instead of a built site. These are
 * the folders each framework writes its built site into.
 */
export const frameworkOutputDirectories: Record<string, string> = {
  vite: "dist",
  react: "build",
  vue: "dist",
  angular: "dist/browser",
  nextjs: "out",
};

/**
 * Installs and builds with the repository's own package manager. A repository
 * that ships a bun, pnpm or yarn lockfile is not an npm project: npm has to
 * re-resolve the whole dependency graph from scratch, and on some graphs it
 * fails outright ("Cannot read properties of null (reading 'edgesOut')") before
 * the build ever starts.
 */
export function packageManagerCommands(manager: PackageManager): { install: string; build: string } {
  return { install: `${manager} install`, build: `${manager} run build` };
}

/** Workspace folders that hold deployable apps rather than shared libraries. */
const APP_DIRECTORY_HINTS = ["artifacts", "apps", "app", "sites", "packages", "services"];

const APP_NAME_PATTERN = /(app|site|web|client|frontend|ui|www|portal|dashboard)/i;

/** How many workspace packages are inspected before giving up (bounds GitHub calls). */
const MAX_CANDIDATES = 12;

export function detectFramework(packageJsonText: string | null): Framework {
  if (!packageJsonText) return "static";
  try {
    const packageJson = JSON.parse(packageJsonText) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const dependencies = { ...packageJson.dependencies, ...packageJson.devDependencies };
    // TanStack Start also depends on React and Vite, so it is checked first:
    // it is a server-rendered app, not a static single-page build.
    if (
      dependencies["@tanstack/react-start"] ||
      dependencies["@tanstack/solid-start"] ||
      dependencies["@tanstack/start"]
    ) return "tanstack-start";
    if (dependencies["@angular/core"]) return "angular";
    if (dependencies.next) return "nextjs";
    if (dependencies.vue) return "vue";
    if (dependencies.vite && dependencies.react) return "vite";
    if (dependencies.vite) return "vite";
    if (dependencies.react) return "react";
  } catch {
    return "static";
  }
  return "static";
}

interface PackageManifest {
  name?: unknown;
  scripts?: Record<string, unknown>;
  workspaces?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readPackageJson(packageJsonText: string | null): PackageManifest | null {
  if (!packageJsonText) return null;
  try {
    const parsed = JSON.parse(packageJsonText) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed as PackageManifest;
  } catch {
    return null;
  }
}

/** Workspace globs from pnpm-workspace.yaml, falling back to package.json "workspaces". */
function workspacePatterns(pnpmWorkspaceYaml: string | null, rootPackageJson: ReturnType<typeof readPackageJson>): string[] {
  if (pnpmWorkspaceYaml) {
    const patterns: string[] = [];
    let inPackages = false;
    for (const rawLine of pnpmWorkspaceYaml.split("\n")) {
      const line = rawLine.replace(/#.*$/, "").trimEnd();
      if (!line.trim()) continue;
      if (/^packages\s*:/.test(line)) {
        inPackages = true;
        continue;
      }
      if (!inPackages) continue;
      const match = line.match(/^\s*-\s*['"]?([^'"]+?)['"]?\s*$/);
      if (match) patterns.push(match[1]);
      else if (/^\S/.test(line)) inPackages = false;
    }
    if (patterns.length) return patterns;
  }
  const workspaces = rootPackageJson?.workspaces;
  if (Array.isArray(workspaces)) return workspaces.filter((item): item is string => typeof item === "string");
  if (workspaces && typeof workspaces === "object" && Array.isArray((workspaces as { packages?: unknown }).packages)) {
    return ((workspaces as { packages: unknown[] }).packages).filter((item): item is string => typeof item === "string");
  }
  return [];
}

function joinPath(base: string, child: string): string {
  if (!base || base === ".") return child;
  return `${base}/${child}`;
}

/** Expands workspace globs into the package directories that actually exist. */
async function workspaceDirectories(
  token: string,
  repositoryFullName: string,
  rootDirectory: string,
  patterns: string[],
): Promise<string[]> {
  const directories = new Set<string>();
  for (const pattern of patterns) {
    const normalized = pattern.replace(/^\.\//, "").replace(/\/$/, "");
    if (!normalized || normalized.startsWith("!")) continue;
    if (normalized.endsWith("/*") || normalized.endsWith("/**")) {
      const parent = normalized.replace(/\/\*\*?$/, "");
      const listing = await listGitHubRepositoryDirectory(
        token,
        repositoryFullName,
        joinPath(rootDirectory, parent),
      ).catch(() => []);
      for (const entry of listing) {
        if (entry.type === "dir") directories.add(entry.path);
      }
      continue;
    }
    // A literal path: keep it when the folder holds a package.json.
    const packageJson = await readGitHubRepositoryFile(
      token,
      repositoryFullName,
      joinPath(joinPath(rootDirectory, normalized), "package.json"),
    ).catch(() => null);
    if (packageJson) directories.add(joinPath(rootDirectory, normalized));
  }
  return [...directories];
}

function preferenceScore(directory: string): number {
  const segments = directory.split("/");
  const name = segments[segments.length - 1] ?? directory;
  let score = 0;
  const hintIndex = APP_DIRECTORY_HINTS.indexOf(segments[segments.length - 2] ?? "");
  if (hintIndex >= 0) score -= (APP_DIRECTORY_HINTS.length - hintIndex) * 10;
  if (APP_NAME_PATTERN.test(name)) score -= 5;
  return score;
}

async function detectPackageManager(
  token: string,
  repositoryFullName: string,
  rootDirectory: string,
): Promise<PackageManager> {
  // A lockfile is often larger than the file reader returns, so only its name
  // matters: the folder listing tells which package manager the repo uses.
  const listing = await listGitHubRepositoryDirectory(
    token,
    repositoryFullName,
    rootDirectory || ".",
  ).catch(() => []);
  const names = new Set(
    listing.map(entry => entry.name ?? entry.path.split("/").pop() ?? ""),
  );
  if (names.has("pnpm-lock.yaml")) return "pnpm";
  if (names.has("yarn.lock")) return "yarn";
  if (names.has("bun.lock") || names.has("bun.lockb")) return "bun";
  return "npm";
}

function workspaceBuildPlan(
  packageName: string | null,
  directory: string,
  output: string | undefined,
  manager: PackageManager,
  rootHasWorkspaces: boolean,
  runtime: Runtime,
): Omit<BuildPlan, "directory"> {
  // A Worker site's build output is produced by its own framework plugin, so it
  // has no static folder to point the provider at.
  const target = runtime === "worker" ? null : `${directory}/${output ?? "dist"}`;
  if (manager === "pnpm" && packageName) {
    return {
      framework: "static",
      runtime,
      installCommand: "pnpm install",
      buildCommand: `pnpm --filter ${packageName} run build`,
      outputDirectory: target,
    };
  }
  if (manager === "yarn" && packageName && rootHasWorkspaces) {
    return {
      framework: "static",
      runtime,
      installCommand: "yarn install",
      buildCommand: `yarn workspace ${packageName} build`,
      outputDirectory: target,
    };
  }
  if (manager === "npm" && packageName && rootHasWorkspaces) {
    return {
      framework: "static",
      runtime,
      installCommand: "npm install",
      buildCommand: `npm run build --workspace ${packageName}`,
      outputDirectory: target,
    };
  }
  // No workspace tooling to lean on: build the app folder on its own.
  const commands = packageManagerCommands(manager);
  return {
    framework: "static",
    runtime,
    installCommand: commands.install,
    buildCommand: `cd ${directory} && ${commands.install} && ${commands.build}`,
    outputDirectory: target,
  };
}

/**
 * The install and build commands for a framework the user picked explicitly.
 * The repository's lockfile still decides which package manager runs them.
 */
export async function frameworkCommands(
  token: string,
  repositoryFullName: string,
  rootDirectory: string,
  framework: Framework,
): Promise<{
  runtime: Runtime;
  installCommand: string | null;
  buildCommand: string | null;
  outputDirectory: string | null;
}> {
  const runtime = runtimeForFramework(framework);
  if (framework === "auto" || framework === "static") {
    return { runtime, installCommand: null, buildCommand: null, outputDirectory: null };
  }
  const commands = packageManagerCommands(await detectPackageManager(token, repositoryFullName, rootDirectory));
  return {
    runtime,
    installCommand: commands.install,
    buildCommand: commands.build,
    // A Worker framework builds its own output layout; it has no static folder.
    outputDirectory: runtime === "worker" ? null : frameworkOutputDirectories[framework] ?? null,
  };
}

/**
 * Chooses the build plan for a repository. A framework at the configured root
 * wins; when the root is a monorepo shell (no framework dependencies of its
 * own), the workspace app that has a build script is used instead, so Pages
 * gets real install/build/output commands instead of publishing raw source.
 */
export async function resolveBuildPlan(
  token: string,
  repositoryFullName: string,
  rootDirectory: string,
): Promise<BuildPlan> {
  const rootPackageText = await readGitHubRepositoryFile(
    token,
    repositoryFullName,
    joinPath(rootDirectory, "package.json"),
  ).catch(() => null);
  const rootFramework = detectFramework(rootPackageText);
  if (rootFramework !== "static") {
    return {
      framework: rootFramework,
      ...(await frameworkCommands(token, repositoryFullName, rootDirectory, rootFramework)),
      directory: null,
    };
  }

  const rootPackageJson = readPackageJson(rootPackageText);
  const pnpmWorkspaceYaml = await readGitHubRepositoryFile(
    token,
    repositoryFullName,
    joinPath(rootDirectory, "pnpm-workspace.yaml"),
  ).catch(() => null);
  const patterns = workspacePatterns(pnpmWorkspaceYaml, rootPackageJson);
  if (!patterns.length) {
    return {
      framework: "static",
      runtime: "static",
      installCommand: null,
      buildCommand: null,
      outputDirectory: null,
      directory: null,
    };
  }

  const directories = (await workspaceDirectories(token, repositoryFullName, rootDirectory, patterns))
    .sort((left, right) => preferenceScore(left) - preferenceScore(right) || left.localeCompare(right))
    .slice(0, MAX_CANDIDATES);
  if (!directories.length) {
    return {
      framework: "static",
      runtime: "static",
      installCommand: null,
      buildCommand: null,
      outputDirectory: null,
      directory: null,
    };
  }

  const manager = await detectPackageManager(token, repositoryFullName, rootDirectory);
  const rootHasWorkspaces = Array.isArray(rootPackageJson?.workspaces) ||
    Boolean(rootPackageJson?.workspaces && typeof rootPackageJson.workspaces === "object") ||
    Boolean(pnpmWorkspaceYaml);

  for (const directory of directories) {
    const packageText = await readGitHubRepositoryFile(
      token,
      repositoryFullName,
      `${directory}/package.json`,
    ).catch(() => null);
    const framework = detectFramework(packageText);
    if (framework === "static") continue;
    const packageJson = readPackageJson(packageText);
    if (typeof packageJson?.scripts?.build !== "string") continue;
    const plan = workspaceBuildPlan(
      typeof packageJson.name === "string" ? packageJson.name : null,
      directory,
      frameworkOutputDirectories[framework],
      manager,
      rootHasWorkspaces,
      runtimeForFramework(framework),
    );
    return { ...plan, framework, directory };
  }

  return {
    framework: "static",
    runtime: "static",
    installCommand: null,
    buildCommand: null,
    outputDirectory: null,
    directory: null,
  };
}
