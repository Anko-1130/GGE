import test from "node:test";
import assert from "node:assert/strict";
import { ProbeGrid } from "../src/graphics/GI/ProbeGrid.js";
import { ProbeVolume } from "../src/graphics/GI/ProbeVolume.js";
import { evaluateProbeVisibility, probeToPointVector } from "../src/graphics/GI/ProbeVisibility.js";
import {
  blendDDGIProbeHistory,
  classifyDDGIProbe,
  computeDDGIRelocation,
  createDDGIUpdatePlan,
  DDGI_PROBE_CLASS
} from "../src/graphics/GI/DDGIUpdate.js";

test("DDGI visibility uses directional distance moments and suppresses wall leaks", () => {
  assert.equal(evaluateProbeVisibility({
    distance: 0.5,
    meanDistance: 1,
    meanSquaredDistance: 1,
    bias: 0
  }), 1);
  const blocked = evaluateProbeVisibility({
    distance: 0.8,
    meanDistance: 0.2,
    meanSquaredDistance: 0.04,
    bias: 0,
    minimumVariance: 1e-4,
    lightLeakReduction: 0.2
  });
  assert.equal(blocked, 0);
  assert.ok(evaluateProbeVisibility({
    distance: 0.4,
    meanDistance: 0.2,
    meanSquaredDistance: 0.08,
    bias: 0
  }) > 0);
  assert.throws(() => evaluateProbeVisibility({
    distance: 1, meanDistance: 2, meanSquaredDistance: 1
  }), /second distance moment/);
});

test("DDGI probe volume applies visibility before normalized trilinear blending", () => {
  const grid = new ProbeGrid({ origin: [0, 0, 0], spacing: 1, dimensions: [2, 1, 1] });
  const volume = new ProbeVolume(grid);
  const unoccluded = new Float32Array(27);
  const occluded = new Float32Array(27);
  unoccluded[0] = 1;
  occluded[0] = 3;
  volume.setProbe(0, 0, 0, unoccluded);
  volume.setProbe(1, 0, 0, occluded);

  const sampled = volume.sampleCoefficients([0.5, 0, 0], {
    visibilityBias: 0,
    minimumVariance: 1e-4,
    visibilitySampler: (probeIndex) => probeIndex === 0
      ? { meanDistance: 1, meanSquaredDistance: 1 }
      : { meanDistance: 0.1, meanSquaredDistance: 0.01 }
  });
  assert.ok(sampled);
  assert.ok(Math.abs(sampled[0] - 1) < 1e-6);
  assert.deepEqual(probeToPointVector([0, 0, 0], [0, 3, 4]), {
    direction: [0, 0.6, 0.8],
    distance: 5
  });
});

test("DDGI classifies, relocates and bounds probe offsets", () => {
  assert.equal(classifyDDGIProbe({
    validRayFraction: 0.02, minimumDistance: 0.1, relocationThreshold: 0.2
  }), DDGI_PROBE_CLASS.INACTIVE);
  assert.equal(classifyDDGIProbe({
    validRayFraction: 0.8, minimumDistance: 0.1, relocationThreshold: 0.2
  }), DDGI_PROBE_CLASS.NEEDS_RELOCATION);
  assert.equal(classifyDDGIProbe({
    validRayFraction: 0.8, minimumDistance: 0.4, relocationThreshold: 0.2
  }), DDGI_PROBE_CLASS.ACTIVE);

  const offset = computeDDGIRelocation({
    currentOffset: [0, 0, 0],
    closestDirection: [0, 1, 0],
    closestDistance: 0.1,
    targetDistance: 0.5,
    maximumOffset: 0.2
  });
  assert.ok(Math.abs(Math.hypot(...offset) - 0.2) < 1e-8);
  assert.ok(offset[1] < 0);
});

test("DDGI temporal history is stable and update plans expose the full update order", () => {
  const blended = blendDDGIProbeHistory(
    new Float32Array([1, 2, 3]),
    new Float32Array([3, 4, 5]),
    0.9
  );
  assert.ok([...blended].every((value, index) => Math.abs(value - [1.2, 2.2, 3.2][index]) < 1e-6));
  const plan = createDDGIUpdatePlan(128, {
    irradianceHysteresis: 0.98,
    distanceHysteresis: 0.92
  });
  assert.equal(plan.probeCount, 128);
  assert.deepEqual(plan.updateStages, [
    "capture-directional-distance",
    "classify-probes",
    "relocate-probes",
    "integrate-irradiance-sh9",
    "update-directional-distance-moments",
    "temporal-hysteresis",
    "publish-atlases"
  ]);
  assert.throws(() => blendDDGIProbeHistory([1], [2], 1), /hysteresis/);
});
