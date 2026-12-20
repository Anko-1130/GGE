import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createArtifactStore } from "../storage/artifact-store.js";
import { PostgresStore } from "../data-store.js";
import { initializePlatformSchema } from "../platform-schema.js";
import { runCpuJob, runGpuJob } from "../jobs/handlers.js";

const workerId = randomUUID();
let pool;
let artifacts;
let gpuAdapter = null;
let stopping = false;
let activeJob = null;
const queues = (process.env.GGE_WORKER_QUEUES || process.env.GGE_WORKER_QUEUE || "cpu")
  .split(",").map(value => value.trim()).filter(Boolean);
const GPU_JOB_KINDS = Object.freeze(["mesh.optimize", "texture.generate", "environment.bake", "lightmap.bake"]);
let supportedGpuJobKinds = [...GPU_JOB_KINDS];

function publish(client, payload) {
  return client.query("SELECT pg_notify('gge_events',$1)", [JSON.stringify(payload)]);
}

async function updateHeartbeat(status = "ready") {
  await pool.query(
    `INSERT INTO gge_workers (id,queues,status,last_seen,metadata)
     VALUES ($1,$2,$3,now(),$4::jsonb)
     ON CONFLICT (id) DO UPDATE SET queues=EXCLUDED.queues,status=EXCLUDED.status,
       last_seen=now(),metadata=EXCLUDED.metadata`,
    [workerId, queues, status, JSON.stringify({
      role: queues.includes("gpu") ? "gpu" : "cpu",
      gpu: gpuAdapter?.capabilities ?? null,
      hostname: process.env.RENDER_INSTANCE_ID ? "render-worker" : "external-worker"
    })]
  );
}

async function recoverExpiredJobs() {
  await pool.query(
    `UPDATE gge_jobs
     SET status=CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END,
         error=CASE WHEN attempts >= max_attempts THEN 'Worker lease expired after the final attempt.' ELSE error END,
         available_at=now(),locked_at=NULL,locked_by=NULL,updated_at=now()
     WHERE status='running' AND (locked_at IS NULL OR locked_at < now() - interval '2 minutes')`
  );
}

async function claimJob() {
  const { rows } = await pool.query(
    `WITH candidate AS (
       SELECT id FROM gge_jobs
       WHERE status='queued' AND queue=ANY($1::text[])
         AND (queue <> 'gpu' OR kind=ANY($2::text[]))
         AND available_at <= now()
       ORDER BY priority DESC,created_at
       FOR UPDATE SKIP LOCKED LIMIT 1
     )
     UPDATE gge_jobs AS job
     SET status='running',progress=1,attempts=attempts+1,
         started_at=COALESCE(started_at,now()),locked_at=now(),locked_by=$3,updated_at=now()
     FROM candidate WHERE job.id=candidate.id
     RETURNING job.*`,
    [queues, supportedGpuJobKinds, workerId]
  );
  return rows[0] ?? null;
}

async function processJob(job) {
  activeJob = job;
  const client = await pool.connect();
  let leaseTimer;
  let progress = 1;
  const notify = payload => publish(client, {
    type: "job.updated", ownerId: job.owner_id, projectId: job.project_id,
    job: { id: job.id, ...payload }
  });
  const reportProgress = async (value, message) => {
    const next = Math.max(progress, Math.min(99, Math.round(Number(value) || 0)));
    progress = next;
    const updated = await client.query(
      "UPDATE gge_jobs SET progress=$2,locked_at=now(),updated_at=now() WHERE id=$1 AND locked_by=$3 AND status='running'",
      [job.id, next, workerId]
    );
    if (updated.rowCount === 1) {
      await notify({ status: "running", progress: next, message: message ? String(message).slice(0, 160) : undefined });
    }
  };
  leaseTimer = setInterval(() => {
    Promise.all([
      pool.query("UPDATE gge_jobs SET locked_at=now() WHERE id=$1 AND locked_by=$2 AND status='running'", [job.id, workerId]),
      updateHeartbeat("busy")
    ]).catch(error => console.error("GGE worker lease refresh failed:", error));
  }, 15000);
  leaseTimer.unref?.();

  try {
    await notify({ status: "running", progress: 1 });
    const context = { pool, artifacts, reportProgress, signal: undefined };
    const result = job.queue === "gpu"
      ? await runGpuJob(job, { ...context, gpuAdapter })
      : await runCpuJob(job, context);
    const completed = await client.query(
      `UPDATE gge_jobs SET status='succeeded',progress=100,result=$2::jsonb,error=NULL,
         finished_at=now(),locked_at=NULL,locked_by=NULL,updated_at=now()
       WHERE id=$1 AND locked_by=$3 AND status='running'`,
      [job.id, JSON.stringify(result), workerId]
    );
    if (completed.rowCount === 1) await notify({ status: "succeeded", progress: 100, result });
    else console.warn("GGE worker discarded a result after losing its job lease:", job.id);
  } catch (error) {
    const message = String(error?.message ?? error).slice(0, 2000);
    const retryable = error?.retryable !== false && Number(job.attempts) < Number(job.max_attempts ?? 3);
    const retryDelay = Math.min(300, 5 * (2 ** Math.max(0, Number(job.attempts) - 1)));
    const failed = await client.query(
      `UPDATE gge_jobs SET status=$2,error=$3,available_at=now()+($4::integer * interval '1 second'),
         finished_at=CASE WHEN $2='failed' THEN now() ELSE NULL END,
         locked_at=NULL,locked_by=NULL,updated_at=now()
       WHERE id=$1 AND locked_by=$5 AND status='running'`,
      [job.id, retryable ? "queued" : "failed", message, retryDelay, workerId]
    );
    if (failed.rowCount === 1) await notify({ status: retryable ? "queued" : "failed", error: message });
    else console.warn("GGE worker ignored a failure after losing its job lease:", job.id);
    if (retryable) console.error("GGE job will be retried:", job.id, message);
    else console.error("GGE job failed:", job.id, message);
  } finally {
    clearInterval(leaseTimer);
    client.release();
    activeJob = null;
    await updateHeartbeat(stopping ? "draining" : "ready").catch(() => {});
  }
}

async function loadGpuAdapter() {
  const specifier = process.env.GGE_GPU_ADAPTER_MODULE;
  if (!specifier) throw new Error("GGE_WORKER_QUEUES includes gpu, but GGE_GPU_ADAPTER_MODULE is not configured.");
  const moduleUrl = specifier.startsWith("file:") || specifier.startsWith("node:")
    ? specifier
    : pathToFileURL(path.resolve(specifier)).href;
  const module = await import(moduleUrl);
  const factory = module.createGpuWorkerAdapter ?? module.default;
  if (typeof factory !== "function") throw new Error("GPU adapter must export createGpuWorkerAdapter() or a default factory.");
  gpuAdapter = await factory({ env: process.env });
  if (!gpuAdapter || typeof gpuAdapter !== "object") throw new Error("GPU adapter factory returned an invalid adapter.");
  const advertisedKinds = gpuAdapter.capabilities?.jobKinds;
  if (advertisedKinds != null) {
    if (!Array.isArray(advertisedKinds) || advertisedKinds.some(kind => !GPU_JOB_KINDS.includes(kind))) {
      throw new Error("GPU adapter capabilities.jobKinds must contain supported GPU job kinds only.");
    }
    supportedGpuJobKinds = [...new Set(advertisedKinds)];
  } else if (typeof gpuAdapter.processJob === "function") {
    supportedGpuJobKinds = [...GPU_JOB_KINDS];
  } else if (gpuAdapter.handlers && typeof gpuAdapter.handlers === "object") {
    supportedGpuJobKinds = Object.entries(gpuAdapter.handlers)
      .filter(([, handler]) => typeof handler === "function")
      .map(([kind]) => kind)
      .filter(kind => GPU_JOB_KINDS.includes(kind));
  } else {
    throw new Error("GPU adapter must expose processJob() or per-kind handlers.");
  }
  if (!supportedGpuJobKinds.length) throw new Error("GPU adapter does not advertise any supported job kinds.");
  console.log("GGE GPU worker adapter capabilities:", JSON.stringify({
    ...gpuAdapter.capabilities, jobKinds: supportedGpuJobKinds
  }));
}

export async function startWorker() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for distributed workers.");
  if (!queues.length || queues.some(queue => !["cpu", "gpu"].includes(queue))) throw new Error("GGE_WORKER_QUEUES must contain cpu and/or gpu.");
  if (queues.includes("gpu")) await loadGpuAdapter();

  const { Pool } = await import("pg");
  pool = new Pool({
    connectionString: process.env.DATABASE_URL, max: 4,
    connectionTimeoutMillis: 8000, idleTimeoutMillis: 30000
  });
  await pool.query("SELECT 1");
  await new PostgresStore(pool).initialize();
  await initializePlatformSchema(pool);
  try { artifacts = await createArtifactStore(); }
  catch (error) { console.warn("GGE artifact storage is not configured; asset jobs will remain unavailable:", error.message); }
  await recoverExpiredJobs();
  await updateHeartbeat("ready");
  console.log("GGE distributed worker online:", workerId, queues.join(","));

  const shutdown = () => { stopping = true; };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);

  const heartbeatTimer = setInterval(() => updateHeartbeat(activeJob ? "busy" : "ready").catch(error => console.error("GGE worker heartbeat failed:", error)), 15000);
  const recoveryTimer = setInterval(() => recoverExpiredJobs().catch(error => console.error("GGE expired job recovery failed:", error)), 60000);
  heartbeatTimer.unref?.();
  recoveryTimer.unref?.();
  try {
    while (!stopping) {
      const job = await claimJob();
      if (job) await processJob(job);
      else await delay(750);
    }
  } finally {
    clearInterval(heartbeatTimer);
    clearInterval(recoveryTimer);
    await updateHeartbeat("draining").catch(() => {});
    await pool.query("DELETE FROM gge_workers WHERE id=$1", [workerId]).catch(() => {});
    await pool.end();
  }
}
