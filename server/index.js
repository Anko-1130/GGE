import { createServer } from "node:http";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { EventHub } from "./event-hub.js";
import { LocalFileStore, PostgresStore, validateProjectInput } from "./data-store.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const DEVELOPMENT = process.env.NODE_ENV !== "production";
const SESSION_SECRET = process.env.GGE_SESSION_SECRET || (DEVELOPMENT ? "local-development-only-change-me" : "");
const PORT = Number(process.env.PORT || (DEVELOPMENT ? 5173 : 10000));
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const eventHub = new EventHub();

let pool = null;
let store = null;
let jobWorker = null;
let workerReady = false;
let vite = null;

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin"
  });
  response.end(payload == null ? "" : JSON.stringify(payload));
}

function parseCookies(header = "") {
  const cookies = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    try { cookies[key] = decodeURIComponent(part.slice(index + 1).trim()); } catch {}
  }
  return cookies;
}

function signOwner(ownerId) {
  return createHmac("sha256", SESSION_SECRET).update(ownerId).digest("hex");
}

function getOwnerId(request, response) {
  if (!SESSION_SECRET) throw Object.assign(new Error("GGE_SESSION_SECRET is required in production."), { status: 503 });
  const cookie = parseCookies(request.headers.cookie).gge_guest;
  if (cookie) {
    const [ownerId, signature] = cookie.split(".");
    if (ownerId && UUID_PATTERN.test(ownerId) && signature) {
      const expected = Buffer.from(signOwner(ownerId), "hex");
      const actual = Buffer.from(signature, "hex");
      if (actual.length === expected.length && timingSafeEqual(actual, expected)) return ownerId;
    }
  }
  const ownerId = randomUUID();
  const secure = DEVELOPMENT ? "" : "; Secure";
  response.setHeader("Set-Cookie", "gge_guest=" + ownerId + "." + signOwner(ownerId)
    + "; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000" + secure);
  return ownerId;
}

function assertSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return;
  let parsed;
  try { parsed = new URL(origin); } catch {
    throw Object.assign(new Error("Invalid request origin."), { status: 403 });
  }
  if (parsed.host !== request.headers.host) {
    throw Object.assign(new Error("Cross-origin state changes are not allowed."), { status: 403 });
  }
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES) throw Object.assign(new Error("Request body is too large."), { status: 413 });
    chunks.push(chunk);
  }
  if (!length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Request body must be valid JSON."), { status: 400 }); }
}

function unavailable(response, capability) {
  sendJson(response, 503, {
    error: capability + " is not configured.",
    hint: "Set DATABASE_URL to enable durable PostgreSQL storage and background processing."
  });
}

function toJob(row) {
  if (!row) return null;
  return {
    id: row.id, ownerId: row.owner_id, projectId: row.project_id, kind: row.kind,
    status: row.status, progress: row.progress, payload: row.payload,
    result: row.result, error: row.error, attempts: row.attempts,
    createdAt: row.created_at?.toISOString?.() ?? row.created_at,
    updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at
  };
}

async function handleApi(request, response) {
  const url = new URL(request.url, "http://localhost");
  const pathname = url.pathname;
  const method = request.method || "GET";

  if (pathname === "/api/health" && method === "GET") {
    sendJson(response, 200, {
      status: "ok", runtime: "node",
      storage: store instanceof PostgresStore ? "postgres" : store instanceof LocalFileStore ? "local-file" : "not-configured",
      worker: workerReady ? "ready" : "disabled",
      realtime: pool ? "postgres-notify-sse" : "local-sse"
    });
    return;
  }

  let ownerId;
  try { ownerId = getOwnerId(request, response); }
  catch (error) { sendJson(response, error.status || 503, { error: error.message }); return; }

  if (pathname === "/api/session" && method === "GET") {
    sendJson(response, 200, { id: ownerId, mode: "guest" });
    return;
  }

  if (pathname === "/api/events" && method === "GET") {
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    response.flushHeaders?.();
    eventHub.subscribe(response, ownerId, url.searchParams.get("projectId"));
    return;
  }

  if (pathname === "/api/projects" && method === "GET") {
    if (!store) return unavailable(response, "Project persistence");
    sendJson(response, 200, { projects: await store.listProjects(ownerId) });
    return;
  }

  if (pathname === "/api/projects" && method === "POST") {
    assertSameOrigin(request);
    if (!store) return unavailable(response, "Project persistence");
    const input = await readJson(request);
    const validationError = validateProjectInput(input);
    if (validationError) return sendJson(response, 400, { error: validationError });
    const project = await store.createProject(ownerId, { name: input.name.trim(), document: input.document });
    await eventHub.publish({
      type: "project.updated", ownerId, projectId: project.id,
      project: { id: project.id, name: project.name, revision: project.revision, updatedAt: project.updatedAt }
    }, pool);
    sendJson(response, 201, { project });
    return;
  }

  const projectMatch = pathname.match(/^\/api\/projects\/([0-9a-f-]+)$/i);
  if (projectMatch && UUID_PATTERN.test(projectMatch[1])) {
    const projectId = projectMatch[1];
    if (!store) return unavailable(response, "Project persistence");
    if (method === "GET") {
      const project = await store.getProject(ownerId, projectId);
      return project ? sendJson(response, 200, { project }) : sendJson(response, 404, { error: "Project not found." });
    }
    if (method === "PUT") {
      assertSameOrigin(request);
      const input = await readJson(request);
      const validationError = validateProjectInput(input);
      if (validationError) return sendJson(response, 400, { error: validationError });
      if (!Number.isSafeInteger(input.revision) || input.revision < 1) {
        return sendJson(response, 400, { error: "A valid project revision is required." });
      }
      const result = await store.updateProject(ownerId, projectId, {
        name: input.name.trim(), document: input.document, revision: input.revision
      });
      if (result.missing) return sendJson(response, 404, { error: "Project not found." });
      if (result.conflict) return sendJson(response, 409, {
        error: "Project revision conflict.", currentRevision: result.current.revision
      });
      const project = result.project;
      await eventHub.publish({
        type: "project.updated", ownerId, projectId,
        project: { id: project.id, name: project.name, revision: project.revision, updatedAt: project.updatedAt }
      }, pool);
      return sendJson(response, 200, { project });
    }
    if (method === "DELETE") {
      assertSameOrigin(request);
      const deleted = await store.deleteProject(ownerId, projectId);
      return deleted ? sendJson(response, 204, null) : sendJson(response, 404, { error: "Project not found." });
    }
  }

  const jobCreateMatch = pathname.match(/^\/api\/projects\/([0-9a-f-]+)\/jobs$/i);
  if (jobCreateMatch && method === "POST" && UUID_PATTERN.test(jobCreateMatch[1])) {
    assertSameOrigin(request);
    if (!pool || !workerReady) return unavailable(response, "Durable background job processing");
    const input = await readJson(request);
    if (!new Set(["project.validate", "asset.analyze"]).has(input.kind)) {
      return sendJson(response, 400, { error: "Unsupported job kind." });
    }
    const job = await store.createJob(ownerId, jobCreateMatch[1], input.kind, input.payload ?? {});
    if (!job) return sendJson(response, 404, { error: "Project not found." });
    const normalized = toJob(job);
    await eventHub.publish({
      type: "job.updated", ownerId, projectId: normalized.projectId,
      job: { id: normalized.id, status: normalized.status, progress: normalized.progress }
    }, pool);
    sendJson(response, 202, { job: normalized });
    return;
  }

  const jobMatch = pathname.match(/^\/api\/jobs\/([0-9a-f-]+)$/i);
  if (jobMatch && method === "GET" && UUID_PATTERN.test(jobMatch[1])) {
    if (!pool) return unavailable(response, "Background job storage");
    const job = toJob(await store.getJob(ownerId, jobMatch[1]));
    return job ? sendJson(response, 200, { job }) : sendJson(response, 404, { error: "Job not found." });
  }

  sendJson(response, 404, { error: "API route not found." });
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".wasm": "application/wasm", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
  ".woff2": "font/woff2"
};

async function serveStatic(request, response) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" }); response.end(); return;
  }
  let pathname;
  try { pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname); }
  catch { response.writeHead(400); response.end("Bad request"); return; }
  let target = path.resolve(DIST, "." + pathname);
  if (target !== DIST && !target.startsWith(DIST + path.sep)) {
    response.writeHead(400); response.end("Bad request"); return;
  }
  try {
    const info = await stat(target);
    if (info.isDirectory()) target = path.join(target, "index.html");
  } catch { target = path.join(DIST, "index.html"); }
  try {
    const body = await readFile(target);
    const extension = path.extname(target).toLowerCase();
    const isIndex = path.basename(target) === "index.html";
    response.writeHead(200, {
      "Content-Type": MIME_TYPES[extension] || "application/octet-stream",
      "Cache-Control": isIndex ? "no-cache" : "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin"
    });
    response.end(request.method === "HEAD" ? undefined : body);
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
}

async function initializeStorage() {
  if (process.env.DATABASE_URL) {
    try {
      const { Pool } = await import("pg");
      pool = new Pool({
        connectionString: process.env.DATABASE_URL, max: 8,
        connectionTimeoutMillis: 8000, idleTimeoutMillis: 30000
      });
      await pool.query("SELECT 1");
      store = new PostgresStore(pool);
      await store.initialize();
      try { await eventHub.connect(pool); }
      catch (error) { console.error("GGE realtime listener unavailable:", error); }
      jobWorker = new Worker(new URL("./workers/job.worker.js", import.meta.url));
      jobWorker.on("message", message => {
        if (message?.type === "ready") workerReady = true;
        if (message?.type === "error") {
          workerReady = false;
          console.error("GGE job worker:", message.message);
        }
      });
      jobWorker.on("error", error => { workerReady = false; console.error("GGE job worker failed:", error); });
      jobWorker.on("exit", code => {
        workerReady = false;
        if (code !== 0) console.error("GGE job worker exited with code", code);
      });
    } catch (error) {
      console.error("GGE PostgreSQL initialization failed:", error);
      await pool?.end().catch(() => {});
      pool = null;
      store = null;
    }
  } else if (DEVELOPMENT) {
    const dataDir = path.resolve(process.env.GGE_DATA_DIR || path.join(ROOT, ".data"));
    store = new LocalFileStore(path.join(dataDir, "projects.json"));
    await store.ready;
  }
}

async function start() {
  await initializeStorage();
  const server = createServer((request, response) => {
    if (request.url?.startsWith("/api/")) {
      handleApi(request, response).catch(error => {
        console.error("GGE API request failed:", error);
        if (!response.headersSent) sendJson(response, error.status || 500, { error: error.message || "Internal server error." });
        else response.destroy(error);
      });
      return;
    }
    if (vite) {
      vite.middlewares(request, response, error => {
        if (error) {
          console.error(error);
          if (!response.headersSent) {
            response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
            response.end("Development server error");
          }
        }
      });
      return;
    }
    serveStatic(request, response).catch(error => {
      console.error("GGE static response failed:", error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });

  if (DEVELOPMENT) {
    const { createServer: createViteServer } = await import("vite");
    vite = await createViteServer({
      configFile: path.join(ROOT, "vite.config.js"),
      server: { middlewareMode: true, hmr: { server } },
      appType: "spa"
    });
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log("GGE application server listening on 0.0.0.0:" + PORT);
    console.log("GGE persistence:", store instanceof PostgresStore ? "PostgreSQL"
      : store ? "local file (development)" : "not configured");
  });

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    jobWorker?.postMessage({ type: "stop" });
    await eventHub.close();
    await vite?.close();
    await new Promise(resolve => server.close(resolve));
    await store?.close();
    if (pool) await pool.end().catch(() => {});
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

start().catch(error => {
  console.error("GGE server failed to start:", error);
  process.exitCode = 1;
});
