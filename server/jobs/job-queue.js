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
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw Object.assign(new TypeError("Job payload must be a JSON object."), { status: 400 });
  }
  if (idempotencyKey != null &&
      (typeof idempotencyKey !== "string" || !idempotencyKey.trim() || idempotencyKey.length > 160)) {
    throw Object.assign(new TypeError("Idempotency-Key must contain 1–160 characters."), { status: 400 });
  }

  const id = randomUUID();
  const { rows } = await pool.query(
    `INSERT INTO gge_jobs (id,owner_id,project_id,kind,queue,payload,idempotency_key)
     SELECT $1,$2,p.id,$4,$5,$6::jsonb,$7
     FROM gge_projects p
     WHERE p.id=$3 AND p.owner_id=$2 AND p.deleting=false
     ON CONFLICT (owner_id, idempotency_key)
       WHERE idempotency_key IS NOT NULL
     DO NOTHING
     RETURNING *`,
    [id, ownerId, projectId, kind, queue, JSON.stringify(payload), idempotencyKey]
  );
  if (rows[0]) return rows[0];

  if (idempotencyKey != null) {
    const existing = await pool.query(
      `SELECT *, (project_id=$3 AND kind=$4 AND payload=$5::jsonb) AS request_matches
       FROM gge_jobs WHERE owner_id=$1 AND idempotency_key=$2`,
      [ownerId, idempotencyKey, projectId, kind, JSON.stringify(payload)]
    );
    if (existing.rows[0]) {
      if (!existing.rows[0].request_matches) {
        throw Object.assign(new Error("Idempotency-Key was already used for a different job request."), { status: 409 });
      }
      return existing.rows[0];
    }
  }
  return null;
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
