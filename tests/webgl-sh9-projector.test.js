import test from "node:test";
import assert from "node:assert/strict";
import {
  SH9_INITIAL_FRAGMENT,
  SH9_REDUCE_FRAGMENT,
  createSH9ReductionLevels
} from "../src/graphics/WebGL/WebGLSH9Projector.js";

test("WebGL SH9 reduction hierarchy reaches exactly one texel without dropping odd rows or columns", () => {
  assert.deepEqual(
    createSH9ReductionLevels(1536, 768),
    [
      { width: 1536, height: 768 },
      { width: 768, height: 384 },
      { width: 384, height: 192 },
      { width: 192, height: 96 },
      { width: 96, height: 48 },
      { width: 48, height: 24 },
      { width: 24, height: 12 },
      { width: 12, height: 6 },
      { width: 6, height: 3 },
      { width: 3, height: 2 },
      { width: 2, height: 1 },
      { width: 1, height: 1 }
    ]
  );
  assert.deepEqual(
    createSH9ReductionLevels(7, 3),
    [
      { width: 7, height: 3 },
      { width: 4, height: 2 },
      { width: 2, height: 1 },
      { width: 1, height: 1 }
    ]
  );
});

test("WebGL SH9 projection uses exact equirectangular texel solid angle and all nine real SH basis terms", () => {
  assert.match(SH9_INITIAL_FRAGMENT, /cos\(theta0\) - cos\(theta1\)/);
  assert.match(SH9_INITIAL_FRAGMENT, /2\.0 \* PI \/ float\(uSourceSize\.x\)/);
  for (let coefficient = 0; coefficient < 9; coefficient += 1) {
    assert.match(SH9_INITIAL_FRAGMENT, new RegExp(`uCoefficient == ${coefficient}`));
  }
  assert.match(SH9_INITIAL_FRAGMENT, /texelFetch\(tRadiance/);
  assert.match(SH9_REDUCE_FRAGMENT, /texelFetch\(tInput/);
  assert.match(SH9_REDUCE_FRAGMENT, /origin\.x \+ 1 < uInputSize\.x/);
  assert.match(SH9_REDUCE_FRAGMENT, /origin\.y \+ 1 < uInputSize\.y/);
});

test("WebGL SH9 projection keeps GLSL source compatible with Three.js GLSL3 injection", () => {
  assert.doesNotMatch(SH9_INITIAL_FRAGMENT, /^#version/m);
  assert.doesNotMatch(SH9_REDUCE_FRAGMENT, /^#version/m);
});
