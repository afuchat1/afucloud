import assert from "node:assert/strict";
import test from "node:test";

import { listGitHubRepositoryFiles } from "@workspace/hosting-core";
import { pagesUploadForm } from "../src/lib/pages-upload-form.ts";

const indexHtml = "<!doctype html><title>site</title>";
const stylesCss = "body{margin:0}";

function base64(value) {
  return Buffer.from(value, "utf8").toString("base64");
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

test("A direct upload sends a manifest whose keys are the uploaded files", async () => {
  const form = await pagesUploadForm("main", [
    { path: "index.html", content: new TextEncoder().encode(indexHtml) },
    { path: "styles.css", content: new TextEncoder().encode(stylesCss) },
  ]);

  assert.equal(form.get("branch"), "main");
  const manifest = JSON.parse(form.get("manifest"));
  assert.deepEqual(Object.keys(manifest).sort(), ["/index.html", "/styles.css"]);
  for (const [path, hash] of Object.entries(manifest)) {
    assert.match(hash, /^[a-f0-9]{32}$/);
    assert.ok(form.get(hash) instanceof Blob, `missing uploaded file for ${path}`);
  }
});
