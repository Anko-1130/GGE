import test from "node:test";
import assert from "node:assert/strict";
import { describeWebGLCapabilities } from "../src/core/Renderer/WebGLCapabilities.js";

test("WebGL capability discovery reports limits and supported extensions", () => {
  const values = new Map([
    [1, 8192], [2, 4096], [3, 8192], [4, 16], [5, 30],
    [6, 16], [7, 32], [8, 16], [9, 4]
  ]);
  const extensionNames = new Set([
    "EXT_color_buffer_float",
    "OES_texture_float_linear",
    "EXT_texture_filter_anisotropic",
    "KHR_parallel_shader_compile"
  ]);
  const gl = {
    MAX_TEXTURE_SIZE: 1,
    MAX_CUBE_MAP_TEXTURE_SIZE: 2,
    MAX_RENDERBUFFER_SIZE: 3,
    MAX_VERTEX_ATTRIBS: 4,
    MAX_VARYING_VECTORS: 5,
    MAX_TEXTURE_IMAGE_UNITS: 6,
    MAX_COMBINED_TEXTURE_IMAGE_UNITS: 7,
    MAX_VERTEX_TEXTURE_IMAGE_UNITS: 8,
    MAX_SAMPLES: 9,
    getParameter(parameter) {
      if (parameter === 10) return 8;
      return values.get(parameter) ?? null;
    },
    getExtension(name) {
      if (!extensionNames.has(name)) return null;
      return name === "EXT_texture_filter_anisotropic"
        ? { MAX_TEXTURE_MAX_ANISOTROPY_EXT: 10 }
        : {};
    }
  };

  const capabilities = describeWebGLCapabilities(gl, {
    isWebGL2: true,
    precision: "highp"
  });

  assert.equal(capabilities.api, "WebGL 2");
  assert.equal(capabilities.isWebGL2, true);
  assert.equal(capabilities.maxTextureSize, 8192);
  assert.equal(capabilities.maxSamples, 4);
  assert.equal(capabilities.maxAnisotropy, 8);
  assert.equal(capabilities.extensions.floatColorBuffer, true);
  assert.equal(capabilities.extensions.disjointTimerQuery, false);
  assert.equal(Object.isFrozen(capabilities), true);
});

test("WebGL capability discovery rejects non-context input", () => {
  assert.throws(() => describeWebGLCapabilities(null), /WebGL context/);
});
