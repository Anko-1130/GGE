export async function initializePlatformSchema(pool) {
  await pool.query(`
    ALTER TABLE gge_projects
      ADD COLUMN IF NOT EXISTS deleting boolean NOT NULL DEFAULT false;
    ALTER TABLE gge_jobs
      ADD COLUMN IF NOT EXISTS queue varchar(16) NOT NULL DEFAULT 'cpu',
      ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS available_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 3,
      ADD COLUMN IF NOT EXISTS idempotency_key varchar(160),
      ADD COLUMN IF NOT EXISTS locked_by uuid;
    UPDATE gge_jobs
      SET queue = CASE WHEN kind IN ('mesh.optimize','texture.generate','environment.bake','lightmap.bake') THEN 'gpu' ELSE 'cpu' END
      WHERE queue IS NULL OR queue NOT IN ('cpu','gpu');
    CREATE INDEX IF NOT EXISTS gge_jobs_queue_ready
      ON gge_jobs (queue,priority DESC,available_at,created_at) WHERE status='queued';
    CREATE UNIQUE INDEX IF NOT EXISTS gge_jobs_owner_idempotency
      ON gge_jobs (owner_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE TABLE IF NOT EXISTS gge_assets (
      id uuid PRIMARY KEY,
      owner_id uuid NOT NULL,
      project_id uuid NOT NULL REFERENCES gge_projects(id) ON DELETE CASCADE,
      name varchar(255) NOT NULL,
      mime_type varchar(160) NOT NULL,
      byte_size bigint NOT NULL CHECK (byte_size > 0),
      object_key text NOT NULL UNIQUE,
      status varchar(16) NOT NULL DEFAULT 'uploading'
        CHECK (status IN ('uploading','ready','failed')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS gge_assets_project_created ON gge_assets (owner_id,project_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS gge_workers (
      id uuid PRIMARY KEY,
      queues text[] NOT NULL DEFAULT ARRAY[]::text[],
      status varchar(16) NOT NULL,
      last_seen timestamptz NOT NULL DEFAULT now(),
      metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE INDEX IF NOT EXISTS gge_workers_heartbeat ON gge_workers (last_seen);
  `);
}
