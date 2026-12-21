import test from "node:test";
import assert from "node:assert/strict";
import { enqueueJob, queueForJob } from "../server/jobs/job-queue.js";

function createPool({ insertRows = [], existingRows = [] } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes("INSERT INTO gge_jobs")) return { rows: insertRows };
      if (sql.includes("AS request_matches")) return { rows: existingRows };
      throw new Error("Unexpected SQL: " + sql);
    }
  };
}

test("job enqueue routes known work and returns inserted job", async () => {
  const job = { id: "job-1", kind: "asset.inspect", queue: "cpu", status: "queued" };
  const pool = createPool({ insertRows: [job] });
  const created = await enqueueJob(pool, {
    ownerId: "owner", projectId: "project", kind: "asset.inspect",
    payload: { assetId: "asset" }
  });
  assert.equal(created, job);
  assert.equal(pool.calls.length, 1);
  assert.equal(pool.calls[0].values[4], "cpu");
});

test("idempotency returns the original job only for the same request", async () => {
  const existing = {
    id: "job-1", project_id: "project", kind: "project.validate",
    payload: { deep: true }, request_matches: true
  };
  const pool = createPool({ existingRows: [existing] });
  const result = await enqueueJob(pool, {
    ownerId: "owner", projectId: "project", kind: "project.validate",
    payload: { deep: true }, idempotencyKey: " request-1 "
  });
  assert.equal(result, existing);
  assert.equal(pool.calls[1].values[1], " request-1 ");
});

test("idempotency key reuse for a different project or payload returns conflict", async () => {
  const pool = createPool({
    existingRows: [{ id: "job-1", request_matches: false }]
  });
  await assert.rejects(
    enqueueJob(pool, {
      ownerId: "owner", projectId: "another-project", kind: "project.validate",
      payload: { deep: false }, idempotencyKey: "request-1"
    }),
    error => error.status === 409 && /different job request/.test(error.message)
  );
});

test("job enqueue rejects empty idempotency keys and non-object payloads before querying", async () => {
  const pool = createPool();
  await assert.rejects(
    enqueueJob(pool, {
      ownerId: "owner", projectId: "project", kind: "asset.inspect",
      payload: {}, idempotencyKey: "   "
    }),
    error => error.status === 400
  );
  await assert.rejects(
    enqueueJob(pool, {
      ownerId: "owner", projectId: "project", kind: "asset.inspect",
      payload: ["not", "an object"]
    }),
    error => error.status === 400
  );
  assert.equal(pool.calls.length, 0);
});

test("unknown job kinds are rejected without creating work", () => {
  assert.throws(() => queueForJob("unknown"), error => error.status === 400);
});
