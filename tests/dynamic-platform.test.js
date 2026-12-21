import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWorkspaceStore } from "../src/app/WorkspaceStore.js";
import { LocalFileStore, validateProjectInput } from "../server/data-store.js";

test("workspace selectors notify only when their selected slice changes", () => {
  const store = createWorkspaceStore();
  let workspaceUpdates = 0;
  let selectionUpdates = 0;
  store.subscribeSelector(state => state.workspace, () => workspaceUpdates++);
  store.subscribeSelector(state => state.selection, () => selectionUpdates++);
  store.setMainPanel("Preview");
  store.setSelection({ objectIds: ["node-a", "node-a"], assetIds: [] });
  store.setSelection({ objectIds: ["node-a"], assetIds: [] });
  assert.equal(workspaceUpdates, 1);
  assert.equal(selectionUpdates, 1);
  assert.deepEqual(store.getSnapshot().selection.objectIds, ["node-a"]);
});

test("workspace rejects unknown panels without mutating state", () => {
  const store = createWorkspaceStore();
  assert.throws(() => store.setMainPanel("Unknown"), RangeError);
  assert.equal(store.getSnapshot().workspace.mainPanel, "Graph");
});

test("project input accepts supported GGE documents only", () => {
  const document = { format: "GGE_PROJECT", version: 2, scenes: [] };
  assert.equal(validateProjectInput({ name: "Scene", document }), null);
  assert.notEqual(validateProjectInput({ name: "", document }), null);
  assert.notEqual(validateProjectInput({ name: "Scene", document: [] }), null);
});

test("local project storage persists atomically and rejects stale revisions", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gge-store-"));
  const filePath = path.join(directory, "projects.json");
  try {
    const store = new LocalFileStore(filePath);
    await store.ready;
    const project = await store.createProject("owner-one", {
      name: "First", document: { format: "GGE_PROJECT", scenes: [] }
    });
    assert.equal(project.revision, 1);
    const stale = await store.updateProject("owner-one", project.id, {
      name: "Stale", document: project.document, revision: 0
    });
    assert.equal(stale.conflict, true);
    const updated = await store.updateProject("owner-one", project.id, {
      name: "Updated", document: project.document, revision: 1
    });
    assert.equal(updated.project.revision, 2);
    assert.equal((await store.listProjects("owner-two")).length, 0);
    await store.close();
    const restored = new LocalFileStore(filePath);
    await restored.ready;
    assert.equal((await restored.getProject("owner-one", project.id)).name, "Updated");
    const saved = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(saved.version, 1);
    await restored.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


test("local project persistence can recover after a transient filesystem failure", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gge-store-recovery-"));
  const filePath = path.join(directory, "projects.json");
  try {
    const store = new LocalFileStore(filePath);
    await store.ready;
    // A directory at the destination makes the atomic rename fail after the
    // in-memory project mutation, without breaking the initial file read.
    const { mkdir } = await import("node:fs/promises");
    await mkdir(filePath);

    await assert.rejects(
      store.createProject("owner-one", {
        name: "First attempt",
        document: { format: "GGE_PROJECT", scenes: [] }
      })
    );

    assert.equal(await store.listProjects("owner-one").then(projects => projects.length), 0);
    await rm(filePath, { recursive: true, force: true });
    const recovered = await store.createProject("owner-one", {
      name: "Recovery",
      document: { format: "GGE_PROJECT", scenes: [] }
    });
    assert.equal(recovered.revision, 1);
    await store.close();

    const restored = new LocalFileStore(filePath);
    await restored.ready;
    const projects = await restored.listProjects("owner-one");
    assert.deepEqual(projects.map(project => project.name), ["Recovery"]);
    await restored.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
