import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { buildSite, redactSecrets, run } from "./build.mjs";
import { pauseSiteRoute, resumeSiteRoute } from "./paused-site.mjs";
import { runTranscode, transcodeRequiredFields } from "./transcode.mjs";

const port = Number(process.env.PORT ?? 8081);
const runnerToken = process.env.BUILD_RUNNER_TOKEN;
const maxConcurrentBuilds = 2;
const maxBodyBytes = 1024 * 1024;

const requiredFields = [
  "deploymentId",
  "organizationId",
  "accountId",
  "projectName",
  "repositoryFullName",
  "commitSha",
  "branch",
  "gitToken",
  "providerToken",
  "callbackUrl",
  "callbackToken",
];

const optionalFields = [
  "rootDirectory",
  "runtime",
  "framework",
  "installCommand",
  "buildCommand",
  "outputDirectory",
  "runCommand",
  "provider",
  "siteDomain",
  "commitMessage",
];

const queue = [];
let activeBuilds = 0;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function isFilled(value) {
  if (typeof value === "string") return value.trim() !== "";
  return value !== undefined && value !== null;
}

function authorized(header) {
  // An unset token disables the endpoint entirely rather than accepting anything.
  if (!runnerToken) return false;
  const expected = Buffer.from(`Bearer ${runnerToken}`);
  const given = Buffer.from(typeof header === "string" ? header : "");
  if (given.length !== expected.length) return false;
  return timingSafeEqual(given, expected);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      const error = new Error("Payload too large");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function buildJob(body) {
  const job = {};
  for (const field of [...requiredFields, ...optionalFields]) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    job[field] = typeof value === "string" ? value : String(value);
  }
  // A VPS site runs with its project's own environment variables, so they are
  // kept as a name/value map instead of being flattened into a string.
  if (body.envVars && typeof body.envVars === "object" && !Array.isArray(body.envVars)) {
    const envVars = {};
    for (const [name, value] of Object.entries(body.envVars)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || value === null || value === undefined) continue;
      envVars[name] = String(value);
    }
    job.envVars = envVars;
  }
  return job;
}

function enqueue(task) {
  queue.push(task);
  drain();
}

function drain() {
  while (activeBuilds < maxConcurrentBuilds && queue.length > 0) {
    const task = queue.shift();
    activeBuilds += 1;
    Promise.resolve()
      .then(task)
      .catch((error) => console.error(`[build-runner] build crashed: ${error?.message ?? error}`))
      .finally(() => {
        activeBuilds -= 1;
        drain();
      });
  }
}

async function postCallback(job, payload) {
  try {
    const response = await fetch(job.callbackUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${job.callbackToken}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      console.error(`[build-runner] callback for ${job.deploymentId} returned ${response.status}`);
    }
  } catch (error) {
    console.error(`[build-runner] callback for ${job.deploymentId} failed: ${error?.message ?? error}`);
  }
}

async function runJob(job) {
  const label = `[build-runner] deployment ${job.deploymentId}`;
  try {
    const result = await buildSite(job, { log: (message) => console.log(`${label}: ${message}`) });
    console.log(`${label}: deployed ${result.deploymentUrl}`);
    await postCallback(job, {
      deploymentId: job.deploymentId,
      organizationId: job.organizationId,
      ok: true,
      deploymentUrl: result.deploymentUrl,
      log: result.log,
    });
  } catch (error) {
    const errorMessage = redactSecrets(error?.message ?? String(error), job);
    console.error(`${label}: failed: ${errorMessage}`);
    await postCallback(job, {
      deploymentId: job.deploymentId,
      organizationId: job.organizationId,
      ok: false,
      errorCode: "build_failed",
      errorMessage,
      log: redactSecrets(error?.log ?? "", job),
    });
  }
}

async function handleBuild(req, res) {
  if (!authorized(req.headers.authorization)) {
    sendJson(res, 401, { error: "Unauthorized" });
    return;
  }

  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    const status = error?.statusCode === 413 ? 413 : 400;
    sendJson(res, status, { error: status === 413 ? "Payload too large" : "Invalid JSON body" });
    return;
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    sendJson(res, 400, { error: "Invalid JSON body" });
    return;
  }

  const missing = requiredFields.filter((field) => !isFilled(body[field]));
  if (missing.length > 0) {
    sendJson(res, 400, { error: "Missing required fields", missing });
    return;
  }

  const job = buildJob(body);
  sendJson(res, 202, { accepted: true });
  enqueue(() => runJob(job));
}

/** A media job: the same token as a build, and the same queue behind it. */
async function handleTranscode(req, res) {
  if (!authorized(req.headers.authorization)) {
    sendJson(res, 401, { error: "Unauthorized" });
    return;
  }

  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    const status = error?.statusCode === 413 ? 413 : 400;
    sendJson(res, status, { error: status === 413 ? "Payload too large" : "Invalid JSON body" });
    return;
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    sendJson(res, 400, { error: "Invalid JSON body" });
    return;
  }

  const missing = transcodeRequiredFields.filter((field) => !isFilled(body[field]));
  if (missing.length > 0) {
    sendJson(res, 400, { error: "Missing required fields", missing });
    return;
  }

  const job = {};
  for (const [field, value] of Object.entries(body)) {
    if (value === undefined || value === null) continue;
    job[field] = typeof value === "string" ? value : String(value);
  }
  job.mediaKind = job.mediaKind === "audio" || job.mediaKind === "image" ? job.mediaKind : "video";

  sendJson(res, 202, { accepted: true });
  enqueue(() =>
    runTranscode(job, { log: (message) => console.log(`[build-runner] ${message}`) }).catch((error) =>
      console.error(`[build-runner] transcode crashed: ${error?.message ?? error}`),
    ),
  );
}

/**
 * Pausing and resuming a site on AfuCloud's own server: Caddy stops pointing at
 * the site's container, which keeps running, and answers with the paused page
 * instead. Nothing is rebuilt, so both are answered as soon as they are done.
 */
async function handleSiteRoute(req, res, action) {
  if (!authorized(req.headers.authorization)) {
    sendJson(res, 401, { error: "Unauthorized" });
    return;
  }

  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    const status = error?.statusCode === 413 ? 413 : 400;
    sendJson(res, status, { error: status === 413 ? "Payload too large" : "Invalid JSON body" });
    return;
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    sendJson(res, 400, { error: "Invalid JSON body" });
    return;
  }

  const projectName = typeof body.projectName === "string" ? body.projectName.trim() : "";
  if (!projectName) {
    sendJson(res, 400, { error: "Missing required fields", missing: ["projectName"] });
    return;
  }
  const html = typeof body.html === "string" ? body.html : "";

  try {
    const result =
      action === "pause"
        ? await pauseSiteRoute({ projectName, html, run: (command) => run(command, process.cwd()) })
        : await resumeSiteRoute({ projectName, run: (command) => run(command, process.cwd()) });
    sendJson(res, 200, { [action === "pause" ? "paused" : "resumed"]: true, ...result });
  } catch (error) {
    console.error(`[build-runner] ${action} of ${projectName} failed: ${error?.message ?? error}`);
    sendJson(res, 502, { error: error?.message ?? `The site could not be ${action}d.` });
  }
}

async function handle(req, res) {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method === "GET" && url.pathname === "/healthz") {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "POST" && url.pathname === "/build") {
    await handleBuild(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/pause") {
    await handleSiteRoute(req, res, "pause");
    return;
  }

  if (req.method === "POST" && url.pathname === "/resume") {
    await handleSiteRoute(req, res, "resume");
    return;
  }

  if (req.method === "POST" && url.pathname === "/transcode") {
    await handleTranscode(req, res);
    return;
  }

  sendJson(res, 404, { error: "Not found" });
}

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error(`[build-runner] request failed: ${error?.message ?? error}`);
    if (!res.headersSent) sendJson(res, 500, { error: "Internal error" });
    else res.end();
  });
});

server.on("clientError", (_error, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

process.on("uncaughtException", (error) => {
  console.error(`[build-runner] uncaught exception: ${error?.message ?? error}`);
});

process.on("unhandledRejection", (error) => {
  console.error(`[build-runner] unhandled rejection: ${error?.message ?? error}`);
});

server.listen(port, "0.0.0.0", () => {
  console.log(`[build-runner] listening on 0.0.0.0:${port}`);
  if (!runnerToken) console.warn("[build-runner] BUILD_RUNNER_TOKEN is unset; /build refuses every request");
});
