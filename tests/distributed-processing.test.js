import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { Readable } from "node:stream";
import os from "node:os";
import path from "node:path";
import { LocalArtifactStore } from "../server/storage/artifact-store.js";
import { queueForJob, normalizeJob } from "../server/jobs/job-queue.js";
import { runCpuJob } from "../server/jobs/handlers.js";

test("job routing keeps interactive renderer separate from async CPU and GPU queues", () => {
  assert.equal(queueForJob("project.validate"), "cpu");
  assert.equal(queueForJob("asset.inspect"), "cpu");
  assert.equal(queueForJob("lightmap.bake"), "gpu");
  assert.throws(() => queueForJob("unknown.job"), /Unsupported job kind/);
});

test("job normalization exposes queue and retry metadata", () => {
  const job = normalizeJob({
    id: "job", owner_id: "owner", project_id: "project", kind: "lightmap.bake",
    queue: "gpu", status: "queued", progress: 0, attempts: 0, max_attempts: 4,
    created_at: new Date(0), updated_at: new Date(0)
  });
  assert.equal(job.queue, "gpu");
  assert.equal(job.maxAttempts, 4);
  assert.equal(job.status, "queued");
});

test("local artifact store streams atomically and rejects path traversal", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gge-artifacts-"));
  try {
    const store = new LocalArtifactStore(directory);
    const data = Buffer.from("GGE artifact payload");
    const written = await store.put("projects/p/assets/a.bin", Readable.from([data]), { contentLength: data.length });
    assert.equal(written.size, data.length);
    assert.equal((await store.head("projects/p/assets/a.bin")).size, data.length);
    assert.deepEqual(await readFile(path.join(directory, "projects/p/assets/a.bin")), data);
    await assert.rejects(
      () => store.put("projects/p/assets/too-large.bin", Readable.from([Buffer.alloc(5)]), { contentLength: 4 }),
      /exceeds the declared size/
    );
    await assert.rejects(
      () => store.put("projects/p/assets/too-small.bin", Readable.from([Buffer.alloc(2)]), { contentLength: 4 }),
      /does not match the declared size/
    );
    await assert.rejects(() => store.get("../../outside"), /Invalid artifact/);
    await store.delete("projects/p/assets/a.bin");
    assert.equal(await store.head("projects/p/assets/a.bin"), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CPU project validation reports scene and object counts", async () => {
  const result = await runCpuJob({
    kind: "project.validate",
    payload: { document: { format: "GGE_PROJECT", scenes: [{ scene: { children: [{}, {}] } }] } }
  }, {});
  assert.deepEqual(result, { valid: true, format: "GGE_PROJECT", sceneCount: 1, objectCount: 3 });
});
