import test from "node:test";
import assert from "node:assert/strict";
import {
  configureWebGLBloomSource,
  evaluateWebGLBloomContribution,
  WEBGL_BLOOM_LAYER
} from "../src/graphics/WebGL/WebGLSelectiveBloomPass.js";

test("WebGL selective bloom uses the same soft-knee contribution behavior", () => {
  const threshold = 1.05;
  const knee = 0.08;
  assert.equal(evaluateWebGLBloomContribution(threshold - knee, threshold, knee), 0);
  const atThreshold = evaluateWebGLBloomContribution(threshold, threshold, knee);
  assert.ok(atThreshold > 0 && atThreshold < 1);
  assert.equal(evaluateWebGLBloomContribution(threshold + knee * 2, threshold, knee), 1);
});

test("WebGL bloom source injects a linear output mask without changing main-camera shading", () => {
  const material = {
    isMaterial: true,
    needsUpdate: false,
    onBeforeCompile() {},
    customProgramCacheKey() { return "physical-pbr"; }
  };
  const layerState = { mask: 1 };
  const object = {
    isObject3D: true,
    material,
    userData: {},
    layers: {
      enable(layer) { layerState.mask |= 1 << layer; }
    },
    onBeforeRender() {}
  };

  configureWebGLBloomSource(object, 0.85);
  assert.equal((layerState.mask & (1 << WEBGL_BLOOM_LAYER)) !== 0, true);
  assert.equal(material.needsUpdate, true);
  assert.match(material.customProgramCacheKey(), /gge-webgl-bloom-mask-v1/);

  const shader = {
    fragmentShader: [
      "precision highp float;",
      "void main() {",
      "  #include <opaque_fragment>",
      "}"
    ].join("\n"),
    uniforms: {}
  };
  material.onBeforeCompile(shader, {});
  assert.match(shader.fragmentShader, /uniform float ggeBloomMaskIntensity/);
  assert.match(shader.fragmentShader, /gl_FragColor\.rgb \*= ggeBloomMaskIntensity/);

  const bloomCamera = { layers: { mask: 1 << WEBGL_BLOOM_LAYER } };
  object.onBeforeRender(null, null, bloomCamera, null, material, null);
  assert.equal(shader.uniforms.ggeBloomMaskIntensity.value, 0.85);

  const mainCamera = { layers: { mask: 1 } };
  object.onBeforeRender(null, null, mainCamera, null, material, null);
  assert.equal(shader.uniforms.ggeBloomMaskIntensity.value, 1);
});

test("WebGL bloom source rejects invalid contribution and non-renderable objects", () => {
  assert.throws(() => configureWebGLBloomSource({}, 0.5), /Object3D/);
  const object = {
    isObject3D: true,
    material: { isMaterial: true, onBeforeCompile() {}, customProgramCacheKey() { return ""; } },
    userData: {},
    layers: { enable() {} },
    onBeforeRender() {}
  };
  assert.throws(() => configureWebGLBloomSource(object, 1.1), /intensity/);
});
