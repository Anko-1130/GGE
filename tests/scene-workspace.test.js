import test from "node:test";
import assert from "node:assert/strict";
import { Scene } from "three";
import { SceneWorkspace } from "../src/editor/SceneWorkspace.js";

test("keeps separate scenes and switches the active document", () => {
  const initial = new Scene();
  initial.name = "Main Scene";
  const workspace = new SceneWorkspace(initial);
  const second = workspace.create("Lighting Test");
  assert.equal(workspace.scenes.length, 2);
  assert.equal(workspace.active, second);
  assert.notEqual(workspace.get(second.id).scene, initial);
  assert.equal(workspace.activate(workspace.scenes[0].id).scene, initial);
});

test("renames, locks and protects a scene from accidental activation", () => {
  const workspace = new SceneWorkspace(new Scene());
  const doc = workspace.create("Draft");
  workspace.rename(doc.id, "Environment");
  assert.equal(doc.scene.name, "Environment");
  workspace.setLocked(doc.id, true);
  assert.equal(workspace.activate(doc.id), doc);
  assert.throws(() => workspace.rename(doc.id, "Changed"), /locked/);
  workspace.setLocked(doc.id, false);
  assert.equal(workspace.activate(doc.id), doc);
});

test("cannot remove the final scene and selects a remaining scene after removal", () => {
  const workspace = new SceneWorkspace(new Scene());
  assert.throws(() => workspace.remove(workspace.activeId), /last scene/);
  const first = workspace.active;
  const second = workspace.create("Second");
  const result = workspace.remove(second.id);
  assert.equal(result.removed, second);
  assert.equal(result.active, first);
});

test("reset validates scene documents and restores a requested active scene", () => {
  const workspace = new SceneWorkspace(new Scene());
  const a = { id: "a", name: "A", scene: new Scene(), locked: false };
  const b = { id: "b", name: "B", scene: new Scene(), locked: false };
  assert.equal(workspace.reset([a, b], "b"), b);
  assert.throws(() => workspace.reset([a, a]), /duplicate/);
});


test("reset disposes replaced scene documents but preserves reused scene instances", () => {
  const firstScene = new Scene();
  const workspace = new SceneWorkspace(firstScene);
  const removed = [];
  const oldShowcase = workspace.addExisting(new Scene(), "Graphics Showcase", {
    dispose() { removed.push("showcase"); }
  });
  const retainedScene = new Scene();
  const retained = {
    id: "retained",
    name: "Retained",
    scene: retainedScene,
    locked: false
  };
  workspace.reset([retained], retained.id);

  assert.deepEqual(removed, ["showcase"]);
  assert.equal(workspace.active, retained);
  assert.deepEqual(workspace.consumeDisposeErrors(), []);
  assert.equal(workspace.get(oldShowcase.id), null);
});

test("reset records cleanup failures without leaving the previous workspace active", () => {
  const workspace = new SceneWorkspace(new Scene());
  workspace.addExisting(new Scene(), "Broken Showcase", {
    dispose() { throw new Error("GPU resource release failed"); }
  });
  const replacement = {
    id: "replacement",
    name: "Replacement",
    scene: new Scene(),
    locked: false
  };

  workspace.reset([replacement], replacement.id);
  assert.equal(workspace.active, replacement);
  const errors = workspace.consumeDisposeErrors();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].id !== undefined, true);
  assert.match(errors[0].error.message, /GPU resource release failed/);
  assert.deepEqual(workspace.consumeDisposeErrors(), []);
});
