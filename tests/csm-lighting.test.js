import test from "node:test";
import assert from "node:assert/strict";
import { PerspectiveCamera, Scene } from "three/webgpu";
import { CSMShadowNode } from "three/addons/csm/CSMShadowNode.js";
import { createLighting } from "../src/graphics/Lighting/createLighting.js";

test("showcase lighting installs the native WebGPU CSM on the solar key", () => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(55, 16 / 9, 0.05, 500);
  const lighting = createLighting(scene, {
    camera,
    cascades: 4,
    shadowResolution: 2048,
    shadowFar: 320
  });

  assert.ok(lighting.csm instanceof CSMShadowNode);
  assert.equal(lighting.key.shadow.shadowNode, lighting.csm);
  assert.equal(lighting.csm.camera, camera);
  assert.equal(lighting.csm.cascades, 4);
  assert.equal(lighting.csm.mode, "practical");
  assert.equal(lighting.csm.fade, true);
  assert.equal(scene.children.includes(lighting.key), true);
  assert.equal(scene.children.includes(lighting.key.target), true);

  lighting.csm.dispose();
  scene.clear();
});

test("solar direction updates validate inputs and refresh cascade fitting", () => {
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 250);
  const lighting = createLighting(scene, { camera });
  const firstPosition = lighting.key.position.clone();

  const direction = lighting.setSunDirection([1, 2, 2], 5);
  assert.deepEqual(direction, [1 / 3, 2 / 3, 2 / 3]);
  assert.ok(lighting.key.position.distanceTo(firstPosition) > 0);
  assert.equal(lighting.key.intensity, 5);
  assert.throws(() => lighting.setSunDirection([0, 0, 0]), /cannot be zero/);
  assert.throws(() => lighting.setSunDirection([0, 1, 0], -1), /intensity/);
  assert.throws(() => createLighting(new Scene(), { camera }), /camera/);
  assert.throws(() => createLighting(new Scene(), { camera, cascades: 1 }), /cascade count/);

  lighting.csm.dispose();
  scene.clear();
});
