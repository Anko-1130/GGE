import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultEditorScene } from "../src/graphics/createDefaultEditorScene.js";
import { SceneWorkspace } from "../src/editor/SceneWorkspace.js";

test("default editor scene is a lightweight editable workspace, not a graphics demo", () => {
  const template = createDefaultEditorScene();
  const objects = [];
  template.scene.traverse(object => objects.push(object));

  assert.equal(template.scene.userData.ggeEditorDefault, true);
  assert.equal(template.scene.userData.ggeNightSkyEnabled, false);
  assert.equal(template.scene.userData.ggeContactAOEnabled, false);
  assert.equal(template.scene.background.getHexString(), "202329");
  assert.equal(template.camera.isPerspectiveCamera, true);
  assert.equal(typeof template.controlsFactory, "function");
  const grid = template.scene.getObjectByName("Editor Grid");
  assert.equal(grid?.isLineSegments, true);
  assert.equal(Array.isArray(grid?.material), false);
  assert.equal(objects.some(object => object.isPoints), false);
  assert.equal(objects.some(object => object.name === "GGE Procedural Night Sky"), false);
  assert.equal(objects.some(object => object.name === "GGE Optical Crystal Showcase"), false);
  assert.equal(objects.some(object => object.isDirectionalLight), true);
  assert.equal(objects.some(object => object.isHemisphereLight), true);
});

test("scene workspace creation does not synthesize a procedural night sky", () => {
  const initial = createDefaultEditorScene();
  const workspace = new SceneWorkspace(initial.scene, {
    camera: initial.camera,
    controlsFactory: initial.controlsFactory
  });
  const next = workspace.create("Test Scene");
  const objectNames = [];
  next.scene.traverse(object => objectNames.push(object.name));

  assert.equal(workspace.active, next);
  assert.equal(next.camera.isPerspectiveCamera, true);
  assert.equal(typeof next.controlsFactory, "function");
  assert.equal(objectNames.includes("GGE Procedural Night Sky"), false);
  assert.equal(next.scene.children.some(object => object.isPoints), false);
});


test("default editor scene releases its owned grid and axis GPU resources exactly once", () => {
  const template = createDefaultEditorScene();
  const grid = template.scene.getObjectByName("Editor Grid");
  const axes = template.scene.getObjectByName("World Axes");
  const disposed = [];
  grid.geometry.addEventListener("dispose", () => disposed.push("grid-geometry"));
  for (const material of (Array.isArray(grid.material) ? grid.material : [grid.material])) {
    material.addEventListener("dispose", () => disposed.push("grid-material"));
  }
  axes.geometry.addEventListener("dispose", () => disposed.push("axes-geometry"));
  axes.material.addEventListener("dispose", () => disposed.push("axes-material"));

  template.dispose();
  template.dispose();

  assert.equal(disposed.filter(name => name === "grid-geometry").length, 1);
  assert.equal(disposed.filter(name => name === "axes-geometry").length, 1);
  assert.equal(disposed.filter(name => name === "axes-material").length, 1);
  assert.equal(disposed.filter(name => name === "grid-material").length,
    Array.isArray(grid.material) ? grid.material.length : 1);
});
