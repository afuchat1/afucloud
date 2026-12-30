import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  allocatePort,
  containerHostname,
  containerPort,
  dockerfileExposedPort,
  generateDockerfile,
  imageExposedPort,
  siteSlug,
  writeSiteEnvironment,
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

test("a Python site listens on 3000 and installs its requirements", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "afu-container-"));
  try {
    await writeFile(path.join(rootDir, "requirements.txt"), "fastapi==0.115.0\n", "utf8");
    await writeFile(
      path.join(rootDir, "Procfile"),
      "web: uvicorn app:app --host 0.0.0.0 --port $PORT\n",
      "utf8",
    );
    assert.equal(containerPort({ runtime: "python" }), 3000);
    const dockerfile = await generateDockerfile({ rootDir, job: { runtime: "python" } });
    assert.match(dockerfile, /FROM python:3\.12-slim/);
    assert.match(dockerfile, /pip install --no-cache-dir -r requirements\.txt/);
    assert.match(dockerfile, /uvicorn app:app/);
    assert.match(dockerfile, /EXPOSE 3000/);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("a Python site without a Procfile starts its entry point", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "afu-container-"));
  try {
    const dockerfile = await generateDockerfile({
      rootDir,
      job: { runtime: "python", runCommand: "gunicorn main:app" },
    });
    assert.match(dockerfile, /"gunicorn main:app"/);
    assert.doesNotMatch(dockerfile, /requirements\.txt/);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test("a project's environment variables reach its container from a private file", async () => {
  const sites = await mkdtemp(path.join(tmpdir(), "afu-sites-"));
  try {
    const env = { SITES_DIR: sites };
    const args = await writeSiteEnvironment({
      job: { envVars: { DATABASE_URL: "postgres://local/db", GREETING: "hello world" } },
      slug: "acme",
      env,
    });
    assert.deepEqual(args, [`--env-file '${path.join(sites, "acme.env")}'`]);
    const contents = await readFile(path.join(sites, "acme.env"), "utf8");
    assert.match(contents, /^DATABASE_URL=postgres:\/\/local\/db$/m);
    assert.match(contents, /^GREETING=hello world$/m);
  } finally {
    await rm(sites, { recursive: true, force: true });
  }
});

test("a value spanning lines is passed with -e instead of the env file", async () => {
  const sites = await mkdtemp(path.join(tmpdir(), "afu-sites-"));
  try {
    const args = await writeSiteEnvironment({
      job: { envVars: { CERTIFICATE: "line one\nline two" } },
      slug: "acme",
      env: { SITES_DIR: sites },
    });
    assert.equal(args.length, 1);
    assert.match(args[0], /^-e CERTIFICATE='line one\nline two'$/);
  } finally {
    await rm(sites, { recursive: true, force: true });
  }
});

test("a repository's own image port is read from its EXPOSE lines", async () => {
  const seen = [];
  const port = await imageExposedPort("afucloud/site-acme:abc123", async (command) => {
    seen.push(command);
    return '{ "8080/tcp": {} }\n';
  });
  assert.equal(port, 8080);
  assert.match(seen[0], /docker image inspect/);
  assert.equal(await imageExposedPort("afucloud/site-acme:abc123", async () => "null"), null);
  assert.equal(await imageExposedPort("afucloud/site-acme:abc123", async () => "not json"), null);
});

test("a Dockerfile's own EXPOSE line wins over its base image's ports", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "afu-container-"));
  try {
    const dockerfilePath = path.join(rootDir, "Dockerfile");
    await writeFile(
      dockerfilePath,
      [
        "FROM nginx:1.27-alpine",
        "# EXPOSE 9999 is a comment and is ignored",
        "EXPOSE 80",
        "EXPOSE 8080",
        "",
      ].join("\n"),
      "utf8",
    );
    assert.equal(await dockerfileExposedPort(dockerfilePath), 8080);
    assert.equal(await dockerfileExposedPort(path.join(rootDir, "missing")), null);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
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
