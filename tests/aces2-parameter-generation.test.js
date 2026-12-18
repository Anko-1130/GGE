import test from "node:test";
import assert from "node:assert/strict";
import {
  ACES2_TARGETS,
  generateACES2TargetParameters,
  packACES2WGSLTables
} from "../src/graphics/Color/ACES2Parameters.js";

for (const key of Object.keys(ACES2_TARGETS)) {
  test(`Academy ACES 2 target initialization: ${key}`, () => {
    const p = generateACES2TargetParameters(key);
    assert.equal(p.schema, "gge.aces2.target.v1");
    assert.equal(p.target.peakLuminance, ACES2_TARGETS[key].peakLuminance);
    assert.equal(p.reachM.length, 362);
    assert.equal(p.cuspTable.length, 362);
    assert.equal(p.upperGamma.length, 362);
    assert.equal(p.hues.length, 362);
    assert.ok(Number.isFinite(p.limitJMax) && p.limitJMax > 0);
    assert.ok(Number.isFinite(p.toneScale.forwardLimit) && p.toneScale.forwardLimit > 0);
    for (const table of [p.reachM, p.upperGamma, p.hues]) {
      assert.ok(table.every(Number.isFinite));
    }
    assert.ok(p.reachM.slice(1, 361).every(value => value > 0));
    assert.ok(p.upperGamma.slice(1, 361).every(value => value > 0));
    assert.ok(p.cuspTable.slice(1, 361).every(([J, M, h]) =>
      Number.isFinite(J) && Number.isFinite(M) && Number.isFinite(h) && J > 0 && M > 0
    ));
    for (let i = 2; i <= 361; i++) {
      assert.ok(p.hues[i] > p.hues[i - 1], `hue table is not strictly increasing at ${i}`);
    }
    const packed = packACES2WGSLTables(p);
    assert.equal(packed.gamutTable.length, 362);
    assert.equal(packed.reachTable.length, 362);
    assert.ok(packed.gamutTable.every(entry =>
      entry.cusp.length === 4 && entry.reach.length === 4 &&
      [...entry.cusp, ...entry.reach].every(Number.isFinite)
    ));
    assert.equal(packed.uniforms.transfer, key === "rec709" ? 0 : 1);\n    assert.equal(packed.uniforms.scaleWhite, 0);
    assert.equal(packed.uniforms.inputCam.rgbToCam.length, 9);
    assert.equal(packed.uniforms.limitCam.coneToAab.length, 9);
  });
}

test("ACES 2 target definitions use explicit primaries and transfer functions", () => {
  assert.equal(ACES2_TARGETS.rec709.eotf, "BT1886");
  assert.equal(ACES2_TARGETS.p3.eotf, "PQ");
  assert.equal(ACES2_TARGETS.rec2020.eotf, "PQ");
  assert.deepEqual(ACES2_TARGETS.rec709.primaries.white, [0.3127, 0.3290]);
  assert.deepEqual(ACES2_TARGETS.p3.primaries.white, [0.3127, 0.3290]);
  assert.deepEqual(ACES2_TARGETS.rec2020.primaries.white, [0.3127, 0.3290]);
});
