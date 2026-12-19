import test from "node:test";
import assert from "node:assert/strict";
import { DataTexture, RGBAFormat, FloatType } from "three";
import {
  WEBGL_TAA_FRAGMENT_SHADER,
  WEBGL_TAA_VERTEX_SHADER,
  WebGLTemporalResolvePass
} from "../src/graphics/WebGL/WebGLTemporalResolvePass.js";

function createRenderer() {
  let currentTarget = null;
  const gl = {
    FRAMEBUFFER: 0x8d40,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    getExtension(name) {
      return name === "EXT_color_buffer_float" ? {} : null;
    },
    checkFramebufferStatus() {
      return this.FRAMEBUFFER_COMPLETE;
    }
  };
  return {
    isWebGLRenderer: true,
    autoClear: true,
    domElement: { width: 16, height: 8 },
    getContext: () => gl,
    getRenderTarget: () => currentTarget,
    setRenderTarget(target) { currentTarget = target; },
    clear() {},
    render() {},
    async compileAsync() {}
  };
}

function createFloatTexture(width, height) {
  return new DataTexture(
    new Float32Array(width * height * 4),
    width,
    height,
    RGBAFormat,
    FloatType
  );
}

test("WebGL TAA shader uses pixel motion reprojection, 3x3 clamping and HDR alpha preservation", () => {
  assert.match(WEBGL_TAA_FRAGMENT_SHADER, /texelFetch\(tMotionVectors, pixel, 0\)/);
  assert.match(WEBGL_TAA_FRAGMENT_SHADER, /round\(vec2\(pixel\) - motion\)/);
  assert.match(WEBGL_TAA_FRAGMENT_SHADER, /neighborhoodMin/);
  assert.match(WEBGL_TAA_FRAGMENT_SHADER, /neighborhoodMax/);
  assert.match(WEBGL_TAA_FRAGMENT_SHADER, /clamp\(history\.rgb, neighborhoodMin, neighborhoodMax\)/);
  assert.match(WEBGL_TAA_FRAGMENT_SHADER, /vec4\(result, current\.a\)/);
  assert.doesNotMatch(WEBGL_TAA_FRAGMENT_SHADER, /^#version/m);
  assert.doesNotMatch(WEBGL_TAA_VERTEX_SHADER, /^#version/m);
});

test("WebGL TAA keeps full-size RGBA16F history and ping-pongs two history targets", async () => {
  const renderer = createRenderer();
  const taa = new WebGLTemporalResolvePass(renderer);
  const current = createFloatTexture(16, 8);
  const motion = createFloatTexture(16, 8);

  const first = await taa.resolve({
    currentColor: current,
    motionVectors: motion,
    width: 16,
    height: 8,
    historyValid: false
  });
  assert.equal(first.image.width, 16);
  assert.equal(first.image.height, 8);
  assert.equal(taa.historyValid, true);

  const second = await taa.resolve({
    currentColor: current,
    motionVectors: motion,
    width: 16,
    height: 8
  });
  assert.notEqual(second, first);
  assert.equal(second.image.width, 16);
  assert.equal(second.image.height, 8);

  taa.invalidate();
  assert.equal(taa.historyValid, false);
  const third = await taa.resolve({
    currentColor: current,
    motionVectors: motion,
    width: 16,
    height: 8
  });
  assert.equal(third.image.width, 16);
  assert.equal(taa.historyValid, true);

  taa.dispose();
  current.dispose();
  motion.dispose();
});

test("WebGL TAA invalidates history on full-resolution resize and validates inputs", async () => {
  const renderer = createRenderer();
  const taa = new WebGLTemporalResolvePass(renderer);
  const current = createFloatTexture(16, 8);
  const motion = createFloatTexture(16, 8);
  await taa.resolve({ currentColor: current, motionVectors: motion, width: 16, height: 8 });
  assert.equal(taa.historyValid, true);

  assert.throws(() => taa.resize(0, 8), /positive safe integers/);
  assert.throws(() => taa.setHistoryWeight(0.98), /\[0, 0.97\]/);
  await assert.rejects(
    taa.resolve({ currentColor: current, motionVectors: motion, width: 15, height: 8 }),
    /dimensions/
  );
  assert.equal(taa.resize(32, 16), true);
  assert.equal(taa.historyValid, false);
  assert.equal(taa.historyTargets[0].texture.type, FloatType === 1015 ? FloatType : taa.historyTargets[0].texture.type);
  taa.dispose();
  current.dispose();
  motion.dispose();
});
