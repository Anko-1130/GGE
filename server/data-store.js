import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export class LocalFileStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.projects = new Map();
    this.ready = this.#load();
    this.persistQueue = Promise.resolve();
  }
  async #load() {
    try {
      const saved = JSON.parse(await readFile(this.filePath, "utf8"));
      for (const project of saved.projects ?? []) this.projects.set(project.id, project);
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  async #persist() {
    await this.ready;
    const snapshot = JSON.stringify({ version: 1, projects: [...this.projects.values()] });
    // A failed disk write must reject its caller, but must not poison the
    // serial queue forever. A later save snapshots the current Map and can
    // recover after a transient filesystem error.
    this.persistQueue = this.persistQueue.catch(() => {}).then(async () => {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      const temporary = this.filePath + "." + randomUUID() + ".tmp";
      try {
        await writeFile(temporary, snapshot, { mode: 0o600 });
        await rename(temporary, this.filePath);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
    });
    return this.persistQueue;
  }
  async listProjects(ownerId) {
    await this.ready;
    return [...this.projects.values()].filter(project => project.ownerId === ownerId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(({ document, ...project }) => structuredClone(project));
  }
  async getProject(ownerId, id) {
    await this.ready;
    const project = this.projects.get(id);
    return project?.ownerId === ownerId ? structuredClone(project) : null;
  }
  async createProject(ownerId, input) {
    await this.ready;
    const now = new Date().toISOString();
    const project = { id: randomUUID(), ownerId, name: input.name, document: structuredClone(input.document),
      revision: 1, createdAt: now, updatedAt: now };
    this.projects.set(project.id, project);
    await this.#persist();
    return structuredClone(project);
  }
  async updateProject(ownerId, id, input) {
    await this.ready;
    const current = this.projects.get(id);
    if (!current || current.ownerId !== ownerId) return { missing: true };
    if (current.revision !== input.revision) return { conflict: true, current: structuredClone(current) };
    const project = { ...current, name: input.name, document: structuredClone(input.document),
      revision: current.revision + 1, updatedAt: new Date().toISOString() };
    this.projects.set(id, project);
    await this.#persist();
    return { project: structuredClone(project) };
  }
  async deleteProject(ownerId, id) {
    await this.ready;
    const current = this.projects.get(id);
    if (!current || current.ownerId !== ownerId) return false;
    this.projects.delete(id);
    await this.#persist();
    return true;
  }
  async close() { await this.persistQueue; }
}

export class LocalFileStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.projects = new Map();
    this.persistQueue = Promise.resolve();
    this.ready = this.#load();
  }

  async #load() {
    try {
      const saved = JSON.parse(await readFile(this.filePath, "utf8"));
      for (const project of saved.projects ?? []) this.projects.set(project.id, project);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  async #writeSnapshot() {
    await this.ready;
    const snapshot = JSON.stringify({ version: 1, projects: [...this.projects.values()] });
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporary = this.filePath + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, snapshot, { mode: 0o600 });
      await rename(temporary, this.filePath);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  #mutate(operation) {
    const next = this.persistQueue.catch(() => {}).then(async () => {
      await this.ready;
      const previous = this.projects;
      this.projects = new Map(previous);
      try {
        const result = operation();
        await this.#writeSnapshot();
        return structuredClone(result);
      } catch (error) {
        // Keep the visible in-memory state consistent with the last durable
        // snapshot; a failed response must not leak a half-committed mutation.
        this.projects = previous;
        throw error;
      }
    });
    this.persistQueue = next;
    return next;
  }

  async #waitForWrites() {
    await this.ready;
    await this.persistQueue.catch(() => {});
  }

  async listProjects(ownerId) {
    await this.#waitForWrites();
    return [...this.projects.values()].filter(project => project.ownerId === ownerId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(({ document, ...project }) => structuredClone(project));
  }

  async getProject(ownerId, id) {
    await this.#waitForWrites();
    const project = this.projects.get(id);
    return project?.ownerId === ownerId ? structuredClone(project) : null;
  }

  async createProject(ownerId, input) {
    return this.#mutate(() => {
      const now = new Date().toISOString();
      const project = {
        id: randomUUID(), ownerId, name: input.name,
        document: structuredClone(input.document),
        revision: 1, createdAt: now, updatedAt: now
      };
      this.projects.set(project.id, project);
      return project;
    });
  }

  async updateProject(ownerId, id, input) {
    return this.#mutate(() => {
      const current = this.projects.get(id);
      if (!current || current.ownerId !== ownerId) return { missing: true };
      if (current.revision !== input.revision) {
        return { conflict: true, current: structuredClone(current) };
      }
      const project = {
        ...current, name: input.name, document: structuredClone(input.document),
        revision: current.revision + 1, updatedAt: new Date().toISOString()
      };
      this.projects.set(id, project);
      return { project };
    });
  }

  async deleteProject(ownerId, id) {
    return this.#mutate(() => {
      const current = this.projects.get(id);
      if (!current || current.ownerId !== ownerId) return false;
      this.projects.delete(id);
      return true;
    });
  }

  async close() {
    await this.ready;
    await this.persistQueue.catch(() => {});
  }
}

export class PostgresStore {
  constructor(pool) { this.pool = pool; }
  async initialize() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS gge_projects (
        id uuid PRIMARY KEY, owner_id uuid NOT NULL, name varchar(120) NOT NULL,
        document jsonb NOT NULL, revision bigint NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS gge_projects_owner_updated ON gge_projects (owner_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS gge_jobs (
        id uuid PRIMARY KEY, owner_id uuid NOT NULL,
        project_id uuid NOT NULL REFERENCES gge_projects(id) ON DELETE CASCADE,
        kind varchar(80) NOT NULL, payload jsonb NOT NULL DEFAULT '{}'::jsonb,
        status varchar(16) NOT NULL DEFAULT 'queued'
          CHECK (status IN ('queued','running','succeeded','failed')),
        progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
        result jsonb, error text, attempts integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        started_at timestamptz, finished_at timestamptz, locked_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS gge_jobs_queue ON gge_jobs (status, created_at) WHERE status = 'queued';
      CREATE INDEX IF NOT EXISTS gge_jobs_owner_created ON gge_jobs (owner_id, created_at DESC);
    `);
  }
  #project(row) {
    if (!row) return null;
    return { id: row.id, ownerId: row.owner_id, name: row.name, document: row.document,
      revision: Number(row.revision), createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
  }
  async listProjects(ownerId) {
    const { rows } = await this.pool.query(
      "SELECT id,owner_id,name,revision,created_at,updated_at FROM gge_projects WHERE owner_id=$1 ORDER BY updated_at DESC", [ownerId]);
    return rows.map(row => ({ id: row.id, ownerId: row.owner_id, name: row.name,
      revision: Number(row.revision), createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() }));
  }
  async getProject(ownerId, id) {
    const { rows } = await this.pool.query("SELECT * FROM gge_projects WHERE id=$1 AND owner_id=$2", [id, ownerId]);
    return this.#project(rows[0]);
  }
  async createProject(ownerId, input) {
    const { rows } = await this.pool.query(
      "INSERT INTO gge_projects (id,owner_id,name,document) VALUES ($1,$2,$3,$4::jsonb) RETURNING *",
      [randomUUID(), ownerId, input.name, JSON.stringify(input.document)]);
    return this.#project(rows[0]);
  }
  async updateProject(ownerId, id, input) {
    const { rows } = await this.pool.query(
      "UPDATE gge_projects SET name=$3,document=$4::jsonb,revision=revision+1,updated_at=now() WHERE id=$1 AND owner_id=$2 AND revision=$5 RETURNING *",
      [id, ownerId, input.name, JSON.stringify(input.document), input.revision]);
    if (rows[0]) return { project: this.#project(rows[0]) };
    const current = await this.getProject(ownerId, id);
    return current ? { conflict: true, current } : { missing: true };
  }
  async deleteProject(ownerId, id) {
    const { rowCount } = await this.pool.query("DELETE FROM gge_projects WHERE id=$1 AND owner_id=$2", [id, ownerId]);
    return rowCount > 0;
  }
  async createJob(ownerId, projectId, kind, payload) {
    const { rows } = await this.pool.query(
      "INSERT INTO gge_jobs (id,owner_id,project_id,kind,payload) SELECT $1,$2,id,$4,$5::jsonb FROM gge_projects WHERE id=$3 AND owner_id=$2 RETURNING *",
      [randomUUID(), ownerId, projectId, kind, JSON.stringify(payload ?? {})]);
    return rows[0] ?? null;
  }
  async getJob(ownerId, id) {
    const { rows } = await this.pool.query("SELECT * FROM gge_jobs WHERE id=$1 AND owner_id=$2", [id, ownerId]);
    return rows[0] ?? null;
  }
  async close() { await this.pool.end(); }
}

export function validateProjectInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "A project object is required.";
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const document = input.document;
  const valid = document && typeof document === "object" && !Array.isArray(document)
    && (document.format === "GGE_PROJECT" || document.scene || Array.isArray(document.scenes));
  if (!name || name.length > 120) return "Project name must contain 1–120 characters.";
  if (!valid) return "The document is not a supported GGE project.";
  return null;
}
