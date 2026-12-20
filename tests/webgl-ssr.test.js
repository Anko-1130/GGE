import test from "node:test";
import assert from "node:assert/strict";
import {
  WEBGL_DEPTH_COPY_FRAGMENT,
  WEBGL_DEPTH_REDUCE_FRAGMENT,
  WEBGL_DEPTH_COPY_MIP_FRAGMENT,
  createWebGLDepthPyramidLevels
} from "../src/graphics/WebGL/WebGLDepthPyramidGenerator.js";
import {
  WEBGL_SSR_FRAGMENT_SHADER,
  createWebGLSSRUniforms
} from "../src/graphics/WebGL/WebGLSSRShader.js";
import { PerspectiveCamera } from "three";
import { createSSRParameters } from "../src/graphics/Reflections/SSRConfig.js";

test("WebGL Hi-Z pyramid creates all full-resolution mip levels", () => {
  assert.deepEqual(
    createWebGLDepthPyramidLevels(1920, 1080),
    [
      { level: 0, width: 1920, height: 1080 },
      { level: 1, width: 960, height: 540 },
      { level: 2, width: 480, height: 270 },
      { level: 3, width: 240, height: 135 },
      { level: 4, width: 120, height: 67 },
      { level: 5, width: 60, height: 33 },
      { level: 6, width: 30, height: 16 },
      { level: 7, width: 15, height: 8 },
      { level: 8, width: 7, height: 4 },
      { level: 9, width: 3, height: 2 },
      { level: 10, width: 1, height: 1 }
    ]
  );
  assert.deepEqual(
    createWebGLDepthPyramidLevels(5, 3),
    [
      { level: 0, width: 5, height: 3 },
      { level: 1, width: 2, height: 1 },
      { level: 2, width: 1, height: 1 }
    ]
  );
});

test("WebGL Hi-Z reduction uses explicit maximum depth and preserves odd edge texels", () => {
  assert.match(WEBGL_DEPTH_COPY_FRAGMENT, /texelFetch\(tSourceDepth, pixel, 0\)/);
  assert.match(WEBGL_DEPTH_REDUCE_FRAGMENT, /farthestDepth = max/);
  assert.match(WEBGL_DEPTH_REDUCE_FRAGMENT, /includeExtraX/);
  assert.match(WEBGL_DEPTH_REDUCE_FRAGMENT, /includeExtraY/);
  assert.match(WEBGL_DEPTH_REDUCE_FRAGMENT, /texelFetch\(tSourcePyramid, coordinate, uSourceMip\)/);
  assert.match(WEBGL_DEPTH_COPY_MIP_FRAGMENT, /texelFetch\(tSource, pixel, 0\)/);
});

test("WebGL Hi-Z and SSR shaders use native GLSL3 hierarchical sampling", () => {
  assert.match(WEBGL_SSR_FRAGMENT_SHADER, /textureSize\(tDepthPyramid, mip\)/);
  assert.match(WEBGL_SSR_FRAGMENT_SHADER, /texelFetch\(tDepthPyramid, mipPixel, mip\)/);
  assert.match(WEBGL_SSR_FRAGMENT_SHADER, /uInverseProjection/);
  assert.match(WEBGL_SSR_FRAGMENT_SHADER, /uProjection/);
  assert.match(WEBGL_SSR_FRAGMENT_SHADER, /uMarch\.w/);
  assert.match(WEBGL_SSR_FRAGMENT_SHADER, /edgeConfidence/);
  assert.match(WEBGL_SSR_FRAGMENT_SHADER, /roughnessConfidence/);
  assert.match(WEBGL_SSR_FRAGMENT_SHADER, /distanceConfidence/);
  assert.doesNotMatch(WEBGL_SSR_FRAGMENT_SHADER, /^#version/m);
});

test("WebGL SSR uniforms preserve camera projection and configured marching values", () => {
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  camera.updateProjectionMatrix();
  const options = createSSRParameters({
    maxDistance: 64,
    maxSteps: 128,
    thickness: 0.08,
    stride: 0.25,
    roughnessCutoff: 0.76
  });
  const uniforms = createWebGLSSRUniforms({
    camera,
    width: 1600,
    height: 900,
    mipLevelCount: 11,
    options
  });
  assert.deepEqual(uniforms.uResolution.value, [1600, 900, 11, 128]);
  assert.deepEqual(uniforms.uMarch.value, [64, 0.08, 0.25, 0.76]);
  assert.deepEqual(uniforms.uProjection.value.elements, camera.projectionMatrix.elements);
  assert.deepEqual(uniforms.uInverseProjection.value.elements, camera.projectionMatrixInverse.elements);
});

test("WebGL SSR uniform creation rejects invalid dimensions and missing cameras", () => {
  const options = createSSRParameters();
  assert.throws(
    () => createWebGLSSRUniforms({
      width: 0, height: 100, mipLevelCount: 1, options
    }),
    /positive safe integers/
  );
  assert.throws(
    () => createWebGLSSRUniforms({
      camera: {}, width: 100, height: 100, mipLevelCount: 1, options
    }),
    /Camera/
  );
});
