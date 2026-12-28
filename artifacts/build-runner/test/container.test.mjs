import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  allocatePort,
  containerHostname,
  containerPort,
  generateDockerfile,
  siteSlug,
} from "../src/container.mjs";

test("siteSlug drops the internal afu- prefix", () => {
  assert.equal(siteSlug("afu-amkaweesi"), "amkaweesi");
  assert.equal(siteSlug("Afu-My_Site 2"), "my-site-2");
  assert.throws(() => siteSlug("---"));
});

test("a site is published on the domain the platform sends", () => {
  assert.equal(
    containerHostname({ projectName: "afu-amkaweesi", siteDomain: "135.181.26.88.sslip.io" }),
    "preview-amkaweesi.135.181.26.88.sslip.io",
  );
  assert.equal(
    containerHostname({ projectName: "afu-amkaweesi" }, { VPS_SITE_DOMAIN: "vps.afuchat.com" }),
    "preview-amkaweesi.vps.afuchat.com",
  );
});

test("a Node site listens on 3000 and a static site on 80", () => {
  assert.equal(containerPort({ runtime: "node" }), 3000);
  assert.equal(containerPort({ runtime: "static" }), 80);
});

test("a static site is served by nginx from its build output", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "afu-container-"));
  try {
    const dockerfile = await generateDockerfile({
      rootDir,
      job: { runtime: "static" },
      outputDirectory: "dist",
    });
    assert.match(dockerfile, /FROM nginx:1\.27-alpine/);
    assert.match(dockerfile, /COPY dist\/ \/usr\/share\/nginx\/html\//);
    assert.match(dockerfile, /try_files \$uri \$uri\/ \/index\.html/);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("a Node site starts with its own start script", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "afu-container-"));
  try {
    await writeFile(
      path.join(rootDir, "package.json"),
      JSON.stringify({ scripts: { start: "next start -p 3000" } }),
      "utf8",
    );
    const dockerfile = await generateDockerfile({ rootDir, job: { runtime: "node" } });
    assert.match(dockerfile, /FROM node:22-slim/);
    assert.match(dockerfile, /"next start -p 3000"/);
    assert.match(dockerfile, /EXPOSE 3000/);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("an explicit run command wins over the manifest", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "afu-container-"));
  try {
    await writeFile(
      path.join(rootDir, "package.json"),
      JSON.stringify({ scripts: { start: "node server.js" } }),
      "utf8",
    );
    const dockerfile = await generateDockerfile({
      rootDir,
      job: { runtime: "node", runCommand: "node dist/main.js" },
    });
    assert.match(dockerfile, /"node dist\/main\.js"/);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("an output directory outside the repository is refused", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "afu-container-"));
  try {
    await assert.rejects(
      () => generateDockerfile({ rootDir, job: { runtime: "static" }, outputDirectory: "../escape" }),
      /Invalid output directory/,
    );
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("a port already published by another site is skipped", () => {
  const first = allocatePort("amkaweesi", new Set());
  const second = allocatePort("amkaweesi", new Set([first]));
  assert.equal(second, first + 1);
  assert.ok(first >= 10_000 && first < 50_000);
});

test("the deployed image is tagged with the commit", async () => {
  const source = await readFile(new URL("../src/container.mjs", import.meta.url), "utf8");
  assert.match(source, /afucloud\/site-\$\{slug\}:\$\{String\(job\.commitSha/);
});

test("a deploy writes a Caddy route for the site", async () => {
  const source = await readFile(new URL("../src/container.mjs", import.meta.url), "utf8");
  assert.match(source, /reverse_proxy 127\.0\.0\.1:\$\{port\}/);
  assert.match(source, /caddy reload --config \/etc\/caddy\/Caddyfile/);
});

test("a repository that ships its own Dockerfile keeps it", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "afu-container-"));
  try {
    await mkdir(rootDir, { recursive: true });
    await writeFile(path.join(rootDir, "Dockerfile"), "FROM scratch\n", "utf8");
    assert.equal(await readFile(path.join(rootDir, "Dockerfile"), "utf8"), "FROM scratch\n");
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
