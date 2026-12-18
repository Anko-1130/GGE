import test from "node:test";
import assert from "node:assert/strict";
import {
  acescgToXYZD60, xyzD60ToAcescg, acescgToLinearSRGB, acescgToLinearRec2020, linearToSRGB, sRGBToLinear,
  linearNitsToPQ, pqToLinearNits, createDisplayOutputConfig
} from "../src/graphics/Color/ACEScg.js";
import {
  sampleGGXVNDF, integrateGGXBRDFLUT,
  evaluateMultipleScatteringCompensation
} from "../src/graphics/IBL/GGXBRDF.js";
import {
  classifyDDGIProbe, computeDDGIRelocation, blendDDGIProbeHistory,
  createDDGIUpdatePlan, DDGI_PROBE_CLASS
} from "../src/graphics/GI/DDGIUpdate.js";

test("ACEScg matrix conversion round-trips scene-linear values, including negative channels", () => {
  const source = [-0.1, 0.4, 2.3];
  const roundTrip = xyzD60ToAcescg(acescgToXYZD60(source));
  roundTrip.forEach((value, i) => assert.ok(Math.abs(value - source[i]) < 2e-8));
});

test("ACEScg display conversions apply D60 to D65 adaptation", () => {
  const neutralSRGB = acescgToLinearSRGB([1, 1, 1]);
  const neutral2020 = acescgToLinearRec2020([1, 1, 1]);
  assert.ok(neutralSRGB.every((value) => Math.abs(value - 1) < 0.015));
  assert.ok(neutral2020.every((value) => Math.abs(value - 1) < 0.015));
});

test("sRGB transfer and PQ transfer functions round-trip", () => {
  for (const value of [-0.02, 0, 0.003, 0.18, 1, 4]) {
    assert.ok(Math.abs(sRGBToLinear(linearToSRGB(value)) - value) < 1e-9);
  }
  for (const nits of [0, 0.1, 1, 100, 203, 1000, 10000]) {
    assert.ok(Math.abs(pqToLinearNits(linearNitsToPQ(nits)) - nits) < Math.max(1e-6, nits * 1e-6));
  }
});

test("display output configuration separates display encoding from required rendering transform", () => {
  const config = createDisplayOutputConfig({ target: "HDR_REC2020_1000_NIT", paperWhiteNits: 203 });
  assert.equal(config.encoding, "PQ");
  assert.equal(config.requiresRenderingTransform, true);
  assert.throws(() => createDisplayOutputConfig({ target: "HDR_REC2020_1000_NIT", paperWhiteNits: 2000 }), RangeError);
});

test("GGX VNDF samples valid upper-hemisphere microfacet normals", () => {
  for (let i = 0; i < 128; i += 1) {
    const h = sampleGGXVNDF([0.3, 0.2, 0.93], 0.35, i / 128, ((i * 73) % 128) / 128);
    assert.ok(Math.abs(Math.hypot(...h) - 1) < 1e-10);
    assert.ok(h[2] >= 0);
  }
});

test("GGX split-sum integration produces finite bounded coefficients", () => {
  for (const roughness of [0.05, 0.25, 0.6, 1]) {
    const result = integrateGGXBRDFLUT(0.5, roughness, 256);
    assert.ok(Number.isFinite(result.A) && Number.isFinite(result.B));
    assert.ok(result.A >= 0 && result.B >= 0);
    assert.ok(result.singleScatterEnergy >= 0);
  }
});

test("multiple-scattering compensation is finite and non-negative", () => {
  assert.ok(evaluateMultipleScatteringCompensation({
    singleScatterAlbedo: 0.7,
    averageSingleScatterAlbedo: 0.8,
    averageFresnel: 0.04
  }) >= 0);
});

test("DDGI classification distinguishes inactive, active and relocation probes", () => {
  assert.equal(classifyDDGIProbe({ validRayFraction: 0.01, minimumDistance: 1, relocationThreshold: 0.2 }), DDGI_PROBE_CLASS.INACTIVE);
  assert.equal(classifyDDGIProbe({ validRayFraction: 0.9, minimumDistance: 0.05, relocationThreshold: 0.2 }), DDGI_PROBE_CLASS.NEEDS_RELOCATION);
  assert.equal(classifyDDGIProbe({ validRayFraction: 0.9, minimumDistance: 1, relocationThreshold: 0.2 }), DDGI_PROBE_CLASS.ACTIVE);
});

test("DDGI relocation moves probes away from close geometry within a bounded offset", () => {
  assert.deepEqual(computeDDGIRelocation({
    currentOffset: [0, 0, 0], closestDirection: [0, 1, 0],
    closestDistance: 0.1, targetDistance: 0.3, maximumOffset: 0.15
  }), [0, -0.15, 0]);
});

test("DDGI temporal hysteresis blends history and current observations", () => {
  assert.deepEqual([...blendDDGIProbeHistory([2, 4], [6, 8], 0.75)], [3, 5]);
});

test("DDGI update plan describes the required ordered update stages", () => {
  const plan = createDDGIUpdatePlan(128);
  assert.equal(plan.probeCount, 128);
  assert.equal(plan.updateStages.length, 7);
  assert.equal(plan.updateStages[0], "capture-directional-distance");
  assert.equal(plan.updateStages.at(-1), "publish-atlases");
});

test("GGX single-scatter white-furnace response stays energy bounded", () => {
  for (const noV of [0.1, 0.25, 0.5, 0.75, 1.0]) {
    for (const roughness of [0.05, 0.2, 0.5, 0.8, 1.0]) {
      const { A, B, singleScatterEnergy } = integrateGGXBRDFLUT(noV, roughness, 512);
      assert.ok(A + B <= 1.01, `single-scatter energy exceeded one at NdotV=${noV}, roughness=${roughness}`);
      assert.ok(singleScatterEnergy <= 1.01);
    }
  }
});

test("DDGI temporal hysteresis converges to a stable stationary observation", () => {
  let history = new Float32Array([0, 0, 0]);
  const current = new Float32Array([1, 0.5, 4]);
  for (let frame = 0; frame < 96; frame += 1) {
    history = blendDDGIProbeHistory(history, current, 0.9);
  }
  for (let channel = 0; channel < current.length; channel += 1) {
    const tolerance = 1e-4 * Math.max(1, Math.abs(current[channel]));
    assert.ok(Math.abs(history[channel] - current[channel]) < tolerance);
  }
});
