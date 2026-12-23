import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { listGitHubRepositoryFiles } from "@workspace/hosting-core";
import {
  pagesAssetManifest,
  pagesAssetUploadBody,
  pagesDeploymentForm,
} from "../src/lib/pages-upload-form.ts";

const indexHtml = "<!doctype html><title>site</title>";
const stylesCss = "body{margin:0}";

function base64(value) {
  return Buffer.from(value, "utf8").toString("base64");
}

function hash(value) {
  return createHash("sha256").update(value, "utf8").digest("hex").slice(0, 32);
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("Repository files are read with the AfuCloud GitHub App", async () => {
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    if (String(url).includes("/git/trees/")) {
      return jsonResponse({
        truncated: false,
        tree: [
          { path: "index.html", type: "blob", sha: "sha-index", size: indexHtml.length },
          { path: "styles.css", type: "blob", sha: "sha-styles", size: stylesCss.length },
          { path: "node_modules/dep/index.js", type: "blob", sha: "sha-dep", size: 12 },
          { path: "assets", type: "tree", sha: "sha-dir" },
        ],
      });
    }
    if (String(url).endsWith("/git/blobs/sha-index")) {
      return jsonResponse({ encoding: "base64", content: base64(indexHtml) });
    }
    if (String(url).endsWith("/git/blobs/sha-styles")) {
      return jsonResponse({ encoding: "base64", content: base64(stylesCss) });
    }
    throw new Error(`Unexpected GitHub request: ${url}`);
  };

  const files = await listGitHubRepositoryFiles("token", "customer/site", "main");
  const decoder = new TextDecoder();
  assert.deepEqual(files.map(file => file.path), ["index.html", "styles.css"]);
  assert.equal(decoder.decode(files[0].content), indexHtml);
  assert.equal(decoder.decode(files[1].content), stylesCss);
  assert.ok(requested[0].includes("/repos/customer/site/git/trees/main?recursive=1"));
});

test("The manifest maps every path to a Pages hash and the deployment form carries no file bytes", async () => {
  const files = [
    { path: "index.html", content: new TextEncoder().encode(indexHtml) },
    { path: "styles.css", content: new TextEncoder().encode(stylesCss) },
    { path: "_headers", content: new TextEncoder().encode("/*\n  X-Frame-Options: DENY\n") },
  ];
  const { manifest } = await pagesAssetManifest(files);

  assert.deepEqual(Object.keys(manifest).sort(), ["/_headers", "/index.html", "/styles.css"]);
  assert.equal(manifest["/index.html"], hash(indexHtml));
  for (const value of Object.values(manifest)) assert.match(value, /^[a-f0-9]{32}$/);

  const form = pagesDeploymentForm("main", manifest, files);
  assert.equal(form.get("branch"), "main");
  assert.equal(typeof form.get("manifest"), "string");
  assert.deepEqual(JSON.parse(form.get("manifest")), manifest);
  for (const value of Object.values(manifest)) {
    assert.equal(form.get(value), null, "files belong in the asset store, not the deployment body");
  }
  const headers = form.get("_headers");
  assert.ok(headers instanceof Blob, "_headers must be sent as a file part");
  assert.equal(await headers.text(), "/*\n  X-Frame-Options: DENY\n");
});

test("Uploaded assets carry their hash, MIME type and base64 bytes", async () => {
  const files = [
    { path: "index.html", content: new TextEncoder().encode(indexHtml) },
    { path: "docs/index.html", content: new TextEncoder().encode(indexHtml) },
    { path: "styles.css", content: new TextEncoder().encode(stylesCss) },
  ];
  const { manifest, assets } = await pagesAssetManifest(files);

  // Identical content is stored once, under one hash.
  assert.equal(assets.length, 2);
  const body = pagesAssetUploadBody(assets);
  assert.deepEqual(body.map(entry => entry.key).sort(), [hash(indexHtml), hash(stylesCss)].sort());

  const html = body.find(entry => entry.key === hash(indexHtml));
  assert.equal(html.base64, true);
  assert.equal(html.metadata.contentType, "text/html");
  assert.equal(Buffer.from(html.value, "base64").toString("utf8"), indexHtml);

  const css = body.find(entry => entry.key === hash(stylesCss));
  assert.equal(css.metadata.contentType, "text/css");

  // Every manifest hash is backed by an asset that gets uploaded.
  for (const value of Object.values(manifest)) {
    assert.ok(body.some(entry => entry.key === value), `no uploaded asset for ${value}`);
  }
});
