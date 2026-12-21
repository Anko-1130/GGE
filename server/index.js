import { createServer } from "node:http";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EventHub } from "./event-hub.js";
import { LocalFileStore, PostgresStore, validateProjectInput } from "./data-store.js";
import { initializePlatformSchema } from "./platform-schema.js";
import { enqueueJob, queueForJob } from "./jobs/job-queue.js";
import { createArtifactStore } from "./storage/artifact-store.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const DEVELOPMENT = process.env.NODE_ENV !== "production";
const SESSION_SECRET = process.env.GGE_SESSION_SECRET || (DEVELOPMENT ? "local-development-only-change-me" : "");
const PORT = Number(process.env.PORT || (DEVELOPMENT ? 5173 : 10000));
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const configuredAssetLimit = Number(process.env.GGE_MAX_ASSET_BYTES);
const MAX_ASSET_BYTES = Number.isSafeInteger(configuredAssetLimit) && configuredAssetLimit > 0
  ? configuredAssetLimit : 2147483648;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const eventHub = new EventHub();

let pool = null;
let store = null;
let artifacts = null;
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
    hint: capability.includes("Asset") ? "Configure an S3-compatible bucket and GGE_S3_* credentials to enable asset storage." : "Set DATABASE_URL to enable durable PostgreSQL storage and background processing."
  });
}

function toJob(row) {
  if (!row) return null;
  return {
    id: row.id, ownerId: row.owner_id, projectId: row.project_id, kind: row.kind,
    queue: row.queue ?? "cpu", status: row.status, progress: row.progress, payload: row.payload,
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
    let workers = { cpu: 0, gpu: 0 };
    if (pool) {
      try {
        const { rows } = await pool.query(
          "SELECT q.queue, count(*)::integer AS count FROM gge_workers w CROSS JOIN LATERAL unnest(w.queues) AS q(queue) WHERE w.last_seen > now() - interval '45 seconds' AND w.status IN ('ready','busy') GROUP BY q.queue"
        );
        for (const row of rows) if (row.queue === "cpu" || row.queue === "gpu") workers[row.queue] = row.count;
      } catch {}
    }
    sendJson(response, 200, {
      status: "ok", runtime: "node",
      storage: store instanceof PostgresStore ? "postgres" : store instanceof LocalFileStore ? "local-file" : "not-configured",
      artifacts: artifacts ? (process.env.GGE_S3_BUCKET ? "object-storage" : "local-development") : "not-configured",
      workers,
      worker: workers.cpu || workers.gpu ? "ready" : "offline",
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
      if (!project) return sendJson(response, 404, { error: "Project not found." });
      if (project.deleting) return sendJson(response, 410, { error: "This project is being deleted." });
      return sendJson(response, 200, { project });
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
      if (result.deleting) return sendJson(response, 410, { error: "This project is being deleted." });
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
      if (pool) {
        let assetRows = [];
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const locked = await client.query(
            "SELECT id FROM gge_projects WHERE id=$1 AND owner_id=$2 FOR UPDATE",
            [projectId, ownerId]
          );
          if (!locked.rows.length) {
            await client.query("ROLLBACK");
            return sendJson(response, 404, { error: "Project not found." });
          }
          // The tombstone is committed before object deletion. Asset creation
          // takes the same project-row lock, so no new object keys can appear
          // after this snapshot. In-flight PUTs are prevented from publishing
          // a ready row by the status-guarded update below.
          await client.query(
            "UPDATE gge_projects SET deleting=true WHERE id=$1 AND owner_id=$2",
            [projectId, ownerId]
          );
          await client.query(
            "UPDATE gge_assets SET status='failed',updated_at=now() WHERE project_id=$1 AND owner_id=$2",
            [projectId, ownerId]
          );
          const assets = await client.query(
            "SELECT object_key FROM gge_assets WHERE project_id=$1 AND owner_id=$2",
            [projectId, ownerId]
          );
          assetRows = assets.rows;
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {});
          throw error;
        } finally {
          client.release();
        }

        if (assetRows.length && !artifacts) {
          return sendJson(response, 503, { error: "Project deletion is pending because asset object storage is unavailable. Retry after storage is restored." });
        }
        const failures = [];
        for (const asset of assetRows) {
          try { await artifacts.delete(asset.object_key); }
          catch (error) { failures.push({ key: asset.object_key, message: error.message }); }
        }
        if (failures.length) {
          console.error("GGE project artifact cleanup is incomplete:", failures);
          return sendJson(response, 502, {
            error: "Project deletion is pending because some asset objects could not be removed. Retry the deletion after storage recovers.",
            failedAssetCount: failures.length
          });
        }
      }
      const deleted = await store.deleteProject(ownerId, projectId);
      if (!deleted) return sendJson(response, 404, { error: "Project not found." });
      try {
        await eventHub.publish({ type: "project.deleted", ownerId, projectId }, pool);
      } catch (error) {
        console.warn("GGE project deletion committed but realtime notification failed:", error);
      }
      return sendJson(response, 204, null);
    }
  }

  const assetCollectionMatch = pathname.match(/^\/api\/projects\/([0-9a-f-]+)\/assets$/i);
  if (assetCollectionMatch && UUID_PATTERN.test(assetCollectionMatch[1])) {
    const projectId = assetCollectionMatch[1];
    if (!pool || !artifacts) return unavailable(response, "Asset object storage");
    const project = await store?.getProject(ownerId, projectId);
    if (!project) return sendJson(response, 404, { error: "Project not found." });
    if (project.deleting) return sendJson(response, 410, { error: "This project is being deleted." });
    if (method === "GET") {
      const { rows } = await pool.query(
        "SELECT id,name,mime_type,byte_size,status,created_at,updated_at FROM gge_assets WHERE owner_id=$1 AND project_id=$2 ORDER BY created_at DESC",
        [ownerId, projectId]
      );
      return sendJson(response, 200, { assets: rows.map(row => ({
        id: row.id, name: row.name, mimeType: row.mime_type, size: Number(row.byte_size),
        status: row.status, createdAt: row.created_at, updatedAt: row.updated_at
      })) });
    }
    if (method === "POST") {
      assertSameOrigin(request);
      const input = await readJson(request);
      const name = typeof input.name === "string" ? (input.name.trim().replaceAll("\\\\", "/").split("/").filter(Boolean).pop() ?? "").slice(0, 255) : "";
      const mimeType = typeof input.mimeType === "string" ? input.mimeType.slice(0, 160) : "application/octet-stream";
      const size = Number(input.size);
      if (!name || /[\x00-\x1f]/.test(name)) return sendJson(response, 400, { error: "A valid asset name is required." });
      if (!Number.isSafeInteger(size) || size < 1 || size > MAX_ASSET_BYTES) {
        return sendJson(response, 413, { error: "Asset size must be between 1 byte and " + MAX_ASSET_BYTES + " bytes." });
      }
      if (!/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(mimeType)) {
        return sendJson(response, 400, { error: "A valid MIME type is required." });
      }
      const id = randomUUID();
      const objectKey = "projects/" + projectId + "/assets/" + id;
      const client = await pool.connect();
      let row;
      try {
        await client.query("BEGIN");
        const lockedProject = await client.query(
          "SELECT id FROM gge_projects WHERE id=$1 AND owner_id=$2 AND deleting=false FOR UPDATE",
          [projectId, ownerId]
        );
        if (!lockedProject.rows.length) {
          await client.query("ROLLBACK");
          return sendJson(response, 410, { error: "This project is being deleted or no longer exists." });
        }
        const inserted = await client.query(
          "INSERT INTO gge_assets (id,owner_id,project_id,name,mime_type,byte_size,object_key) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id,name,mime_type,byte_size,status,created_at",
          [id, ownerId, projectId, name, mimeType, size, objectKey]
        );
        row = inserted.rows[0];
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      return sendJson(response, 201, {
        asset: { id: row.id, name: row.name, mimeType: row.mime_type, size: Number(row.byte_size), status: row.status },
        uploadUrl: "/api/assets/" + id + "/content"
      });
    }
  }

  const assetContentMatch = pathname.match(/^\/api\/assets\/([0-9a-f-]+)\/content$/i);
  if (assetContentMatch && UUID_PATTERN.test(assetContentMatch[1])) {
    const assetId = assetContentMatch[1];
    if (!pool || !artifacts) return unavailable(response, "Asset object storage");
    const { rows } = await pool.query("SELECT * FROM gge_assets WHERE id=$1 AND owner_id=$2", [assetId, ownerId]);
    const asset = rows[0];
    if (!asset) return sendJson(response, 404, { error: "Asset not found." });
    if (method === "PUT") {
      assertSameOrigin(request);
      if (asset.status !== "uploading") return sendJson(response, 409, { error: "This asset upload is not pending." });
      const declaredLength = request.headers["content-length"] == null ? null : Number(request.headers["content-length"]);
      if (declaredLength != null && declaredLength !== Number(asset.byte_size)) {
        return sendJson(response, 400, { error: "Content-Length does not match the declared asset size." });
      }
      try {
        await artifacts.put(asset.object_key, request, {
          contentLength: Number(asset.byte_size), contentType: asset.mime_type
        });
        const stored = await artifacts.head(asset.object_key);
        if (!stored || Number(stored.size) !== Number(asset.byte_size)) {
          throw new Error("Stored artifact size does not match the declared asset size.");
        }
        const readyResult = await pool.query(
          "UPDATE gge_assets SET status='ready',updated_at=now() WHERE id=$1 AND owner_id=$2 AND status='uploading'",
          [assetId, ownerId]
        );
        if (readyResult.rowCount !== 1) {
          throw Object.assign(new Error("The asset upload was cancelled because its project is being deleted."), { status: 409 });
        }
        const job = await enqueueJob(pool, {
          ownerId, projectId: asset.project_id, kind: "asset.inspect", payload: { assetId }
        });
        if (job) {
          await eventHub.publish({
            type: "job.updated", ownerId, projectId: asset.project_id,
            job: { id: job.id, status: job.status, progress: job.progress, queue: job.queue }
          }, pool);
        }
        return sendJson(response, 202, {
          asset: { id: asset.id, name: asset.name, status: "ready" },
          job: job ? toJob(job) : null
        });
      } catch (error) {
        await artifacts.delete(asset.object_key).catch(() => {});
        await pool.query("UPDATE gge_assets SET status='failed',updated_at=now() WHERE id=$1", [assetId]).catch(() => {});
        if (!response.headersSent && !response.destroyed) return sendJson(response, error.status || 500, { error: error.message });
        response.destroy(error);
        return;
      }
    }
    if (method === "GET") {
      if (asset.status !== "ready") return sendJson(response, 409, { error: "Asset upload is not complete." });
      const stream = await artifacts.get(asset.object_key);
      response.writeHead(200, {
        "Content-Type": asset.mime_type,
        "Content-Length": String(asset.byte_size),
        "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(asset.name),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff"
      });
      stream.on("error", error => response.destroy(error));
      stream.pipe(response);
      return;
    }
  }

  const jobCreateMatch = pathname.match(/^\/api\/projects\/([0-9a-f-]+)\/jobs$/i);
  if (jobCreateMatch && method === "POST" && UUID_PATTERN.test(jobCreateMatch[1])) {
    assertSameOrigin(request);
    if (!pool) return unavailable(response, "Durable background job processing");
    const input = await readJson(request);
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return sendJson(response, 400, { error: "A job request object is required." });
    }
    if (input.payload != null &&
        (typeof input.payload !== "object" || Array.isArray(input.payload))) {
      return sendJson(response, 400, { error: "Job payload must be a JSON object." });
    }
    const headerIdempotencyKey = request.headers["idempotency-key"] ?? null;
    if (headerIdempotencyKey != null &&
        (typeof headerIdempotencyKey !== "string" ||
         !headerIdempotencyKey.trim() ||
         headerIdempotencyKey.length > 160)) {
      return sendJson(response, 400, { error: "Idempotency-Key must contain 1–160 characters." });
    }
    const idempotencyKey = headerIdempotencyKey?.trim() ?? null;
    let queue;
    try { queue = queueForJob(input.kind); }
    catch (error) { return sendJson(response, error.status || 400, { error: error.message }); }
    const job = await enqueueJob(pool, {
      ownerId, projectId: jobCreateMatch[1], kind: input.kind,
      payload: input.payload ?? {}, idempotencyKey
    });
    if (!job) return sendJson(response, 404, { error: "Project not found." });
    const normalized = toJob(job);
    normalized.queue = queue;
    await eventHub.publish({
      type: "job.updated", ownerId, projectId: normalized.projectId,
      job: { id: normalized.id, status: normalized.status, progress: normalized.progress, queue: normalized.queue }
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
      await initializePlatformSchema(pool);
      try { await eventHub.connect(pool); }
      catch (error) { console.error("GGE realtime listener unavailable:", error); }
      try { artifacts = await createArtifactStore(); }
      catch (error) { console.warn("GGE asset storage is not configured:", error.message); }
    } catch (error) {
      console.error("GGE PostgreSQL initialization failed:", error);
      await pool?.end().catch(() => {});
      pool = null;
      store = null;
    }
  } else {
    // Free Render mode: keep the editor API usable without paid PostgreSQL or workers.
    // Render's free filesystem is ephemeral, so this is a runtime-local store, not durable production storage.
    const dataDir = path.resolve(process.env.GGE_DATA_DIR || path.join(ROOT, ".data"));
    store = new LocalFileStore(path.join(dataDir, "projects.json"));
    await store.ready;
    artifacts = await createArtifactStore({ production: false });
    console.warn("GGE is running in local-file mode. Data may be lost when the free instance is replaced or restarted.");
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
