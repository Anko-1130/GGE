import test from "node:test";
import assert from "node:assert/strict";
import { hasWebGLShadowCameraChanged } from "../src/graphics/WebGL/createWebGLLighting.js";

test("WebGL CSM camera cache detects changed projection or world matrices", () => {
  const previous = new Float64Array(16);
  const unchanged = new Float64Array(16);
  assert.equal(hasWebGLShadowCameraChanged(previous, unchanged), false);
  unchanged[12] = 0.001;
  assert.equal(hasWebGLShadowCameraChanged(previous, unchanged), true);
});

test("WebGL CSM camera cache treats missing or invalid snapshots as dirty", () => {
  const matrix = new Float64Array(16);
  assert.equal(hasWebGLShadowCameraChanged(null, matrix), true);
  assert.equal(hasWebGLShadowCameraChanged(matrix, new Float64Array(15)), true);
});
