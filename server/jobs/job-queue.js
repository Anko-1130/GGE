import { randomUUID } from "node:crypto";

export const JOB_QUEUES = Object.freeze({
  "project.validate": "cpu",
  "asset.analyze": "cpu",
  "asset.inspect": "cpu",
  "mesh.optimize": "gpu",
  "texture.generate": "gpu",
  "environment.bake": "gpu",
  "lightmap.bake": "gpu"
});

export function queueForJob(kind) {
  const queue = JOB_QUEUES[kind];
  if (!queue) throw Object.assign(new Error("Unsupported job kind: " + kind), { status: 400 });
  return queue;
}

export async function enqueueJob(pool, { ownerId, projectId, kind, payload = {}, idempotencyKey = null }) {
  const queue = queueForJob(kind);
  const id = randomUUID();
  const { rows } = await pool.query(
    `INSERT INTO gge_jobs (id,owner_id,project_id,kind,queue,payload,idempotency_key)
     SELECT $1,$2,p.id,$4,$5,$6::jsonb,$7
     FROM gge_projects p
     WHERE p.id=$3 AND p.owner_id=$2
     ON CONFLICT (owner_id, idempotency_key)
       WHERE idempotency_key IS NOT NULL
     DO NOTHING
     RETURNING *`,
    [id, ownerId, projectId, kind, queue, JSON.stringify(payload), idempotencyKey]
  );
  if (rows[0]) return rows[0];
  if (idempotencyKey) {
    const existing = await pool.query(
      "SELECT * FROM gge_jobs WHERE owner_id=$1 AND idempotency_key=$2",
      [ownerId, idempotencyKey]
    );
    if (existing.rows[0]) return existing.rows[0];
  }
  const project = await pool.query("SELECT 1 FROM gge_projects WHERE id=$1 AND owner_id=$2", [projectId, ownerId]);
  return project.rowCount ? null : null;
}

export function normalizeJob(row) {
  if (!row) return null;
  return {
    id: row.id, ownerId: row.owner_id, projectId: row.project_id, kind: row.kind,
    queue: row.queue ?? JOB_QUEUES[row.kind] ?? "cpu", status: row.status,
    progress: row.progress, payload: row.payload, result: row.result, error: row.error,
    attempts: row.attempts, maxAttempts: row.max_attempts ?? 3,
    createdAt: row.created_at?.toISOString?.() ?? row.created_at,
    updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at
  };
}
