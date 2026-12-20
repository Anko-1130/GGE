import { setTimeout as delay } from "node:timers/promises";
import { parentPort } from "node:worker_threads";

let pool;
let stopping = false;

function countProjectObjects(document) {
  const roots = document.scenes ?? (document.scene ? [{ scene: document.scene }] : []);
  const stack = roots.map(item => item?.scene).filter(Boolean);
  let count = 0;
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    count++;
    if (count > 1000000) throw new Error("Project exceeds the 1,000,000 object analysis limit.");
    for (const child of node.children ?? []) stack.push(child);
  }
  return count;
}

async function runJob(job) {
  if (job.kind === "project.validate") {
    const document = job.payload?.document;
    if (!document || typeof document !== "object" || Array.isArray(document)) throw new Error("Project document is required.");
    if (document.format && document.format !== "GGE_PROJECT") throw new Error("Unsupported project document format.");
    return {
      valid: true, format: document.format ?? "legacy-scene",
      sceneCount: Array.isArray(document.scenes) ? document.scenes.length : 1,
      objectCount: countProjectObjects(document)
    };
  }
  if (job.kind === "asset.analyze") {
    const assets = job.payload?.assets;
    if (!Array.isArray(assets) || assets.length > 5000) throw new Error("Expected at most 5,000 asset descriptors.");
    const totals = { count: assets.length, bytes: 0, byType: {} };
    const normalized = assets.map(asset => {
      const name = typeof asset?.name === "string" ? asset.name.slice(0, 255) : "unnamed";
      const mimeType = typeof asset?.mimeType === "string" ? asset.mimeType.slice(0, 120) : "application/octet-stream";
      const size = Number(asset?.size ?? 0);
      if (!Number.isSafeInteger(size) || size < 0) throw new Error("Asset size must be a non-negative safe integer.");
      totals.bytes += size;
      if (!Number.isSafeInteger(totals.bytes)) throw new Error("Combined asset size is outside the supported range.");
      totals.byType[mimeType] = (totals.byType[mimeType] ?? 0) + 1;
      return { name, mimeType, size };
    });
    return { totals, assets: normalized };
  }
  throw new Error("Unsupported job kind: " + job.kind);
}

async function claimJob() {
  const { rows } = await pool.query(
    "WITH candidate AS (SELECT id FROM gge_jobs WHERE status='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE gge_jobs AS job SET status='running',progress=5,attempts=attempts+1,started_at=now(),updated_at=now() FROM candidate WHERE job.id=candidate.id RETURNING job.*"
  );
  return rows[0] ?? null;
}

async function processJob(job) {
  const client = await pool.connect();
  const lease = setInterval(() => {
    pool.query("UPDATE gge_jobs SET locked_at=now(),updated_at=now() WHERE id=$1 AND status='running'", [job.id])
      .catch(error => console.error("GGE job lease refresh failed:", error));
  }, 30000);
  lease.unref?.();
  try {
    await client.query("SELECT pg_notify('gge_events',$1)", [JSON.stringify({
      type: "job.updated", ownerId: job.owner_id, projectId: job.project_id,
      job: { id: job.id, status: "running", progress: 5 }
    })]);
    const result = await runJob(job);
    await client.query("UPDATE gge_jobs SET status='succeeded',progress=100,result=$2::jsonb,updated_at=now(),finished_at=now(),locked_at=NULL WHERE id=$1",
      [job.id, JSON.stringify(result)]);
    await client.query("SELECT pg_notify('gge_events',$1)", [JSON.stringify({
      type: "job.updated", ownerId: job.owner_id, projectId: job.project_id,
      job: { id: job.id, status: "succeeded", progress: 100, result }
    })]);
  } catch (error) {
    const message = String(error?.message ?? error).slice(0, 2000);
    await client.query("UPDATE gge_jobs SET status='failed',error=$2,updated_at=now(),finished_at=now(),locked_at=NULL WHERE id=$1", [job.id, message]);
    await client.query("SELECT pg_notify('gge_events',$1)", [JSON.stringify({
      type: "job.updated", ownerId: job.owner_id, projectId: job.project_id,
      job: { id: job.id, status: "failed", error: message }
    })]);
  } finally { clearInterval(lease); client.release(); }
}

async function main() {
  const { Pool } = await import("pg");
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 8000, idleTimeoutMillis: 30000 });
  await pool.query("SELECT 1");
  await pool.query("UPDATE gge_jobs SET status='queued',progress=0,locked_at=NULL,updated_at=now() WHERE status='running' AND (locked_at IS NULL OR locked_at < now() - interval '2 minutes')");
  parentPort?.postMessage({ type: "ready" });
  while (!stopping) {
    const job = await claimJob();
    if (job) await processJob(job);
    else await delay(750);
  }
}
parentPort?.on("message", message => { if (message?.type === "stop") stopping = true; });
main().catch(error => {
  parentPort?.postMessage({ type: "error", message: String(error?.message ?? error) });
  process.exitCode = 1;
}).finally(async () => { await pool?.end().catch(() => {}); });
