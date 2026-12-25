import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { hasStaticExport, nextConfigPaths } from "../src/lib/next-config.ts";

test("nextConfigPaths covers every Next config filename at the repository root", () => {
  const paths = nextConfigPaths(".");
  assert.ok(paths.includes("next.config.js"));
  assert.ok(paths.includes("next.config.mjs"));
  assert.ok(paths.every((path) => !path.includes("/")));
});

test("nextConfigPaths reads a monorepo workspace folder", () => {
  assert.deepEqual(
    nextConfigPaths("artifacts/afucloud"),
    [
      "artifacts/afucloud/next.config.js",
      "artifacts/afucloud/next.config.mjs",
      "artifacts/afucloud/next.config.cjs",
      "artifacts/afucloud/next.config.ts",
      "artifacts/afucloud/next.config.mts",
    ],
  );
});

test("hasStaticExport accepts both quote styles and rejects a server-only config", () => {
  assert.equal(hasStaticExport("const config = { output: 'export' };"), true);
  assert.equal(hasStaticExport('module.exports = { output: "export" };'), true);
  assert.equal(hasStaticExport("const config = { reactStrictMode: true };"), false);
  assert.equal(hasStaticExport(null), false);
});

test("the AfuCloud dashboard's own next.config.mjs is detected as a static export", async () => {
  const configPath = fileURLToPath(new URL("../../afucloud/next.config.mjs", import.meta.url));
  const config = await readFile(configPath, "utf8");
  assert.equal(hasStaticExport(config), true);
});
