import assert from "node:assert/strict";
import test from "node:test";
import { resolveBuildPlan, detectFramework } from "../src/lib/framework-detect.ts";

const REPO = "octocat/site";

const viteAppPackage = JSON.stringify({
  name: "@workspace/ajs-remote-jobs",
  private: true,
  scripts: { build: "vite build", dev: "vite" },
  dependencies: { react: "^19.1.0" },
  devDependencies: { vite: "^7.3.2" },
});

const libraryPackage = JSON.stringify({
  name: "@workspace/db",
  scripts: { build: "tsc" },
  dependencies: { "drizzle-orm": "^0.45.2" },
});

const monorepoRootPackage = JSON.stringify({
  name: "workspace",
  private: true,
  scripts: { build: "pnpm -r --if-present run build" },
  devDependencies: { typescript: "~5.9.3" },
});

const pnpmWorkspace = "packages:\n  - 'artifacts/*'\n  - lib/*\n";

/**
 * Answers GitHub's contents API from a path map: a string is a file, an array
 * is a directory listing, undefined is a 404.
 */
function stubGitHub(routes) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = decodeURIComponent(String(url).split("/contents/")[1] ?? "");
    const entry = routes[path];
    if (entry === undefined) {
      return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    }
    if (Array.isArray(entry)) {
      return new Response(JSON.stringify(entry.map(name => ({
        name,
        path: path ? `${path}/${name}` : name,
        type: name.includes(".") ? "file" : "dir",
      }))), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({
      type: "file",
      encoding: "base64",
      size: entry.length,
      content: Buffer.from(entry, "utf8").toString("base64"),
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return () => {
    globalThis.fetch = original;
  };
}

test("a monorepo root resolves the workspace app that actually builds", async () => {
  const restore = stubGitHub({
    // The lockfile is only recognised by name: reading it can exceed the file
    // reader's size cap, so the root listing decides the package manager.
    "": ["package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml", "artifacts", "lib"],
    "package.json": monorepoRootPackage,
    "pnpm-workspace.yaml": pnpmWorkspace,
    artifacts: ["ajs-remote-jobs", "api-server"],
    "artifacts/ajs-remote-jobs/package.json": viteAppPackage,
    "artifacts/api-server/package.json": JSON.stringify({
      name: "@workspace/api-server",
      scripts: { build: "node build.mjs" },
    }),
    lib: ["db"],
    "lib/db/package.json": libraryPackage,
  });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.framework, "vite");
    assert.equal(plan.installCommand, "pnpm install");
    assert.equal(plan.buildCommand, "pnpm --filter @workspace/ajs-remote-jobs run build");
    assert.equal(plan.outputDirectory, "artifacts/ajs-remote-jobs/dist");
    assert.equal(plan.directory, "artifacts/ajs-remote-jobs");
  } finally {
    restore();
  }
});

test("a framework at the repository root keeps the standard commands", async () => {
  const restore = stubGitHub({
    "package.json": viteAppPackage,
  });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.framework, "vite");
    assert.equal(plan.installCommand, "npm install");
    assert.equal(plan.buildCommand, "npm run build");
    assert.equal(plan.outputDirectory, "dist");
  } finally {
    restore();
  }
});

test("a monorepo with no deployable app stays static instead of inventing commands", async () => {
  const restore = stubGitHub({
    "package.json": monorepoRootPackage,
    "pnpm-workspace.yaml": pnpmWorkspace,
    artifacts: ["api-server"],
    "artifacts/api-server/package.json": JSON.stringify({
      name: "@workspace/api-server",
      scripts: { build: "node build.mjs" },
    }),
  });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.framework, "static");
    assert.equal(plan.buildCommand, null);
    assert.equal(plan.outputDirectory, null);
  } finally {
    restore();
  }
});

test("an npm workspace uses workspace-aware commands", async () => {
  const restore = stubGitHub({
    "package.json": JSON.stringify({
      name: "root",
      private: true,
      workspaces: ["apps/*"],
      devDependencies: { typescript: "^5.0.0" },
    }),
    apps: ["web"],
    "apps/web/package.json": JSON.stringify({
      name: "web",
      scripts: { build: "vite build" },
      devDependencies: { vite: "^7.0.0", react: "^19.0.0" },
    }),
  });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.framework, "vite");
    assert.equal(plan.installCommand, "npm install");
    assert.equal(plan.buildCommand, "npm run build --workspace web");
    assert.equal(plan.outputDirectory, "apps/web/dist");
  } finally {
    restore();
  }
});

test("a bun repository installs with bun instead of npm", async () => {
  const restore = stubGitHub({
    "": ["package.json", "bun.lock", "bunfig.toml"],
    "package.json": viteAppPackage,
  });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.framework, "vite");
    assert.equal(plan.installCommand, "bun install");
    assert.equal(plan.buildCommand, "bun run build");
    assert.equal(plan.outputDirectory, "dist");
  } finally {
    restore();
  }
});

test("a bun workspace app installs with bun inside its folder", async () => {
  const restore = stubGitHub({
    "": ["package.json", "bun.lock"],
    "package.json": JSON.stringify({
      name: "root",
      private: true,
      workspaces: ["apps/*"],
      devDependencies: { typescript: "^5.0.0" },
    }),
    apps: ["web"],
    "apps/web/package.json": JSON.stringify({
      name: "web",
      scripts: { build: "vite build" },
      devDependencies: { vite: "^7.0.0", react: "^19.0.0" },
    }),
  });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.installCommand, "bun install");
    assert.equal(plan.buildCommand, "cd apps/web && bun install && bun run build");
    assert.equal(plan.outputDirectory, "apps/web/dist");
  } finally {
    restore();
  }
});

test("a pnpm repository installs with pnpm at the root", async () => {
  const restore = stubGitHub({
    "": ["package.json", "pnpm-lock.yaml"],
    "package.json": viteAppPackage,
  });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.installCommand, "pnpm install");
    assert.equal(plan.buildCommand, "pnpm run build");
  } finally {
    restore();
  }
});

test("detectFramework reads framework dependencies from either dependency block", () => {
  assert.equal(detectFramework(null), "static");
  assert.equal(detectFramework("{ not json"), "static");
  assert.equal(detectFramework(JSON.stringify({ dependencies: { next: "^15.0.0" } })), "nextjs");
  assert.equal(detectFramework(JSON.stringify({ devDependencies: { vue: "^3.5.0" } })), "vue");
});

const tanstackStartPackage = JSON.stringify({
  name: "ngabo-site",
  private: true,
  scripts: { build: "vite build", dev: "vite dev" },
  dependencies: {
    react: "^19.1.0",
    "@tanstack/react-router": "^1.0.0",
    "@tanstack/react-start": "^1.0.0",
  },
  devDependencies: { vite: "^7.3.2" },
});

test("a TanStack Start app resolves a Worker build plan, not a static upload", async () => {
  const restore = stubGitHub({ "package.json": tanstackStartPackage });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.framework, "tanstack-start");
    // A server-rendered app has no static folder to publish, so it deploys as a
    // Worker and the plan carries no output directory.
    assert.equal(plan.runtime, "worker");
    assert.equal(plan.installCommand, "npm install");
    assert.equal(plan.buildCommand, "npm run build");
    assert.equal(plan.outputDirectory, null);
  } finally {
    restore();
  }
});

test("a TanStack Start workspace app is planned as a Worker site", async () => {
  const restore = stubGitHub({
    "": ["package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml", "artifacts"],
    "package.json": monorepoRootPackage,
    "pnpm-workspace.yaml": pnpmWorkspace,
    artifacts: ["ngabo-site"],
    "artifacts/ngabo-site/package.json": tanstackStartPackage,
  });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.framework, "tanstack-start");
    assert.equal(plan.runtime, "worker");
    assert.equal(plan.installCommand, "pnpm install");
    assert.equal(plan.buildCommand, "pnpm --filter ngabo-site run build");
    assert.equal(plan.outputDirectory, null);
    assert.equal(plan.directory, "artifacts/ngabo-site");
  } finally {
    restore();
  }
});

test("a Next.js app is planned as a server-rendered site, not a static upload", async () => {
  // A Next app that does not opt into `output: 'export'` has no folder of static
  // files, so it is deployed as an application. Treating it as a static site is
  // what made AfuCloud reject Next.js projects it can in fact build.
  const nextAppPackage = JSON.stringify({
    name: "my-next-app",
    private: true,
    scripts: { build: "next build", start: "next start" },
    dependencies: { next: "^15.0.0", react: "^19.1.0" },
  });
  const restore = stubGitHub({ "package.json": nextAppPackage });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.framework, "nextjs");
    assert.equal(plan.runtime, "worker");
    assert.equal(plan.outputDirectory, null);
  } finally {
    restore();
  }
});

test("a Next.js workspace app is planned as a server-rendered site", async () => {
  const nextAppPackage = JSON.stringify({
    name: "my-next-app",
    private: true,
    scripts: { build: "next build" },
    dependencies: { next: "^15.0.0", react: "^19.1.0" },
  });
  const restore = stubGitHub({
    "": ["package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml", "artifacts"],
    "package.json": monorepoRootPackage,
    "pnpm-workspace.yaml": pnpmWorkspace,
    artifacts: ["my-next-app"],
    "artifacts/my-next-app/package.json": nextAppPackage,
  });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.framework, "nextjs");
    assert.equal(plan.runtime, "worker");
    assert.equal(plan.directory, "artifacts/my-next-app");
  } finally {
    restore();
  }
});

test("a static site keeps the static runtime", async () => {
  const restore = stubGitHub({ "package.json": viteAppPackage });
  try {
    const plan = await resolveBuildPlan("token", REPO, ".");
    assert.equal(plan.runtime, "static");
  } finally {
    restore();
  }
});

test("detectFramework recognises TanStack Start before plain React or Vite", () => {
  assert.equal(detectFramework(tanstackStartPackage), "tanstack-start");
  assert.equal(
    detectFramework(JSON.stringify({ dependencies: { "@tanstack/start": "^1.0.0", react: "^19.0.0" } })),
    "tanstack-start",
  );
  assert.equal(detectFramework(JSON.stringify({ dependencies: { react: "^19.0.0", vite: "^7.0.0" } })), "vite");
});
