import test from "node:test";
import assert from "node:assert/strict";
import { generateACES2TargetParameters } from "../src/graphics/Color/ACES2Parameters.js";
import {
  ACES2_FRAGMENT_SHADER,
  ACES2_VERTEX_SHADER,
  packACES2GLSLTables
} from "../src/graphics/WebGL/ACES2GLSLShader.js";

for (const target of ["rec709", "p3", "rec2020"]) {
  test(`WebGL ACES 2 ${target} tables preserve Academy's padded lookup domains`, () => {
    const parameters = generateACES2TargetParameters(target);
    const tables = packACES2GLSLTables(parameters);
    assert.equal(tables.gamut.length, 362 * 4);
    assert.equal(tables.reach.length, 362 * 4);
    const expectedFirstEntry = [
      parameters.cuspTable[0][2],
      parameters.cuspTable[0][0],
      parameters.cuspTable[0][1],
      parameters.upperGamma[0]
    ];
    expectedFirstEntry.forEach((expected, channel) => {
      const actual = tables.gamut[channel];
      const tolerance = Math.max(1, Math.abs(expected)) * 2e-7;
      assert.ok(
        Math.abs(actual - expected) <= tolerance,
        `Float32 table channel ${channel} differs by more than ${tolerance}`
      );
    });
    assert.equal(tables.gamut.every(Number.isFinite), true);
    assert.equal(tables.reach.every(Number.isFinite), true);
  });
}

test("WebGL ACES 2 GLSL contains hue-dependent gamut and display encoding stages", () => {
  assert.match(ACES2_FRAGMENT_SHADER, /gamutCompress/);
  assert.match(ACES2_FRAGMENT_SHADER, /sampleUpperHullGamma/);
  assert.match(ACES2_FRAGMENT_SHADER, /sampleReachM/);
  assert.match(ACES2_FRAGMENT_SHADER, /pqEncodeNits/);
  assert.match(ACES2_FRAGMENT_SHADER, /BT\.1886/);
  assert.match(ACES2_FRAGMENT_SHADER, /uExposure/);
  assert.doesNotMatch(ACES2_FRAGMENT_SHADER, /^#version/m);
  assert.doesNotMatch(ACES2_VERTEX_SHADER, /^#version/m);
});

test("WebGL ACES 2 lookup packer rejects malformed Academy data", () => {
  assert.throws(() => packACES2GLSLTables({ schema: "gge.aces2.target.v1" }), /362 padded entries/);
});


test("ACES 2 output reports framebuffer restoration errors separately from draw errors", async () => {
  const { ACES2OutputTransformGLSL } = await import("../src/graphics/WebGL/ACES2OutputTransformGLSL.js");
  const transform = new ACES2OutputTransformGLSL();
  const originalTarget = { name: "caller-target" };
  const errors = [];
  let targetChanges = 0;
  const gl = {
    NO_ERROR: 0,
    getError() { return errors.shift() ?? 0; }
  };
  const renderer = {
    isWebGLRenderer: true,
    getContext: () => gl,
    getRenderTarget: () => originalTarget,
    setRenderTarget() {
      targetChanges++;
      if (targetChanges === 2) errors.push(0x502);
    },
    render() {}
  };

  try {
    assert.throws(
      () => transform.render(renderer, { isTexture: true }),
      /framebuffer restoration failed: 0x502/
    );
  } finally {
    transform.dispose();
  }
});

test("ACES 2 output preserves the primary draw failure while restoring the caller target", async () => {
  const { ACES2OutputTransformGLSL } = await import("../src/graphics/WebGL/ACES2OutputTransformGLSL.js");
  const transform = new ACES2OutputTransformGLSL();
  let targetChanges = 0;
  const errors = [];
  const renderer = {
    isWebGLRenderer: true,
    getContext: () => ({
      NO_ERROR: 0,
      getError() { return errors.shift() ?? 0; }
    }),
    getRenderTarget: () => null,
    setRenderTarget() { targetChanges++; },
    render() { errors.push(0x502); }
  };

  try {
    assert.throws(
      () => transform.render(renderer, { isTexture: true }),
      /ACES 2 fullscreen draw failed: 0x502/
    );
    assert.equal(targetChanges, 2);
  } finally {
    transform.dispose();
  }
});
