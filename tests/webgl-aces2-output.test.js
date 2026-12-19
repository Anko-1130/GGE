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
    assert.deepEqual(
      [...tables.gamut.slice(0, 4)],
      [
        parameters.cuspTable[0][2],
        parameters.cuspTable[0][0],
        parameters.cuspTable[0][1],
        parameters.upperGamma[0]
      ]
    );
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
