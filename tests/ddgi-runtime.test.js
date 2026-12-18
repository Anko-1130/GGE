import test from "node:test";
import assert from "node:assert/strict";
import { ProbeGrid } from "../src/graphics/GI/ProbeGrid.js";
import { ProbeVolume } from "../src/graphics/GI/ProbeVolume.js";
import { halfFloatToFloat } from "../src/graphics/GI/EquirectangularSH9.js";
import {
  createProbeVolumeFromGPUReadback,
  DDGIMaterialBridge,
  float32ToFloat16,
  packDDGIProbeAtlas
} from "../src/graphics/GI/DDGIMaterialBridge.js";
import { evaluateProbeVisibility, probeToPointVector } from "../src/graphics/GI/ProbeVisibility.js";
import {
  blendDDGIProbeHistory,
  classifyDDGIProbe,
  computeDDGIRelocation,
  createDDGIUpdatePlan,
  fillDDGIEnvironmentMisses,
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


test("DDGI material atlas packs SH9 into padded RGBA16F 3D slices", () => {
  const grid = new ProbeGrid({ dimensions: [1, 1, 2], spacing: 2, origin: [1, 2, 3] });
  const volume = new ProbeVolume(grid);
  volume.coefficients.set(Array.from({ length: 27 }, (_, index) => index + 1), 0);
  volume.coefficients.set(Array.from({ length: 27 }, (_, index) => index + 101), 27);
  volume.validity[1] = 0;
  const packed = packDDGIProbeAtlas(volume);
  assert.deepEqual(
    { width: packed.width, height: packed.height, depth: packed.depth, subvolumeDepth: packed.subvolumeDepth },
    { width: 1, height: 1, depth: 28, subvolumeDepth: 4 }
  );
  const texel = (slice, z, channel) => {
    const offset = ((slice * 4 + z) * 4) + channel;
    return halfFloatToFloat(packed.data[offset]);
  };
  assert.deepEqual([0, 1, 2, 3].map((channel) => texel(0, 1, channel)), [1, 2, 3, 4]);
  assert.deepEqual([0, 1, 2, 3].map((channel) => texel(0, 2, channel)), [0, 0, 0, 0]);
  assert.equal(texel(0, 0, 0), 1);
  assert.equal(texel(0, 3, 0), 0);
  assert.deepEqual([...packed.validityData], [255, 0]);
  assert.deepEqual([0, 1, 2, 3].map((channel) => texel(6, 1, channel)), [25, 26, 27, 0]);
});

test("DDGI GPU readback converts vec4 SH records and filters non-active probes", () => {
  const grid = new ProbeGrid({ dimensions: [2, 1, 1] });
  const sh = new Float32Array(2 * 9 * 4);
  sh.set([1, 2, 3, 0], 0);
  sh.set([4, 5, 6, 0], 4);
  const states = new Uint32Array(2 * 8);
  const stateFloats = new Float32Array(states.buffer);
  stateFloats[0] = 0.1;
  stateFloats[1] = -0.2;
  stateFloats[2] = 0.3;
  states[4] = DDGI_PROBE_CLASS.ACTIVE;
  states[8 + 4] = DDGI_PROBE_CLASS.INACTIVE;
  const moments = new Float32Array(2 * 18);
  moments.set([1, 2, 3, 4, 5, 6], 0);
  const volume = createProbeVolumeFromGPUReadback(grid, {
    irradiance: sh.buffer,
    distanceMoments: moments.buffer,
    probeStates: states.buffer
  });
  assert.deepEqual([...volume.coefficients.slice(0, 6)], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...volume.validity], [1, 0]);
  volume.relocations.slice(0, 3).forEach((value, index) => assert.ok(Math.abs(value - [0.1, -0.2, 0.3][index]) < 1e-6));
  assert.deepEqual([...volume.visibilityMoments.slice(0, 6)], [1, 2, 3, 4, 5, 6]);
});

test("DDGI material bridge exposes a scene-lighting context and updates without rebuilding it", () => {
  const bridge = new DDGIMaterialBridge();
  const contextNode = bridge.contextNode;
  const transitions = [];
  bridge.onActivationChanged = (active) => transitions.push(active);
  assert.equal(bridge.getGI(null), null, "no DDGI shader contribution is added before a volume is published");
  const volume = new ProbeVolume(new ProbeGrid({ dimensions: [2, 2, 2], spacing: 3, origin: [4, 5, 6] }));
  bridge.setProbeVolume(volume, { intensity: 0.75 });
  assert.equal(bridge.hasVolume, true);
  assert.deepEqual(transitions, [true]);
  assert.equal(bridge.contextNode, contextNode);
  assert.equal(bridge.intensity, 0.75);
  assert.deepEqual(bridge.texture.image.data.length, 2 * 2 * 28 * 4);
  assert.deepEqual(bridge.validityTexture.image.data.length, 2 * 2 * 2);
  assert.deepEqual(
    [bridge.originUniform.value.x, bridge.originUniform.value.y, bridge.originUniform.value.z],
    [4, 5, 6]
  );
  assert.equal(bridge.clearProbeVolume(), true);
  assert.equal(bridge.getGI(null), null);
  assert.deepEqual(transitions, [true, false]);
  assert.equal(bridge.clearProbeVolume(), false);
  bridge.dispose();
  assert.throws(() => bridge.setProbeVolume(volume), /disposed/);
});

test("DDGI half-float atlas conversion preserves signed SH values", () => {
  for (const value of [-12.5, -1, -0.125, 0, 0.5, 1, 13.25]) {
    const decoded = halfFloatToFloat(float32ToFloat16(value));
    assert.ok(Math.abs(decoded - value) <= Math.max(1e-5, Math.abs(value) * 1e-3));
  }
  assert.throws(() => float32ToFloat16(Infinity), /finite/);
});


test("DDGI atlas applies fractional confidence to SH before renormalized filtering", () => {
  const grid = new ProbeGrid({ dimensions: [1, 1, 1] });
  const volume = new ProbeVolume(grid);
  volume.coefficients.set(Array.from({ length: 27 }, (_, index) => index + 2));
  volume.validity[0] = 0.5;
  const packed = packDDGIProbeAtlas(volume);
  const firstCoefficient = halfFloatToFloat(packed.data[4]);
  assert.ok(Math.abs(firstCoefficient - 1) < 1e-6);
  assert.equal(packed.validityData[0], 128);
  assert.throws(() => {
    volume.validity[0] = 1.1;
    packDDGIProbeAtlas(volume);
  }, /validity weights outside/);
});


test("DDGI atmosphere integration fills only explicitly marked environment misses", () => {
  const observations = new Float32Array([
    0, 1, 0, 0.4, 1, 2, 3, 1,
    1, 0, 0, 0, 0, 0, 0, 0
  ]);
  const prepared = fillDDGIEnvironmentMisses(
    observations,
    new Uint8Array([0, 1]),
    (direction) => {
      assert.deepEqual(direction, [1, 0, 0]);
      return [4, 5, 6];
    }
  );
  assert.deepEqual([...prepared.slice(0, 8)], [...observations.slice(0, 8)]);
  assert.deepEqual([...prepared.slice(8, 16)], [1, 0, 0, 1, 4, 5, 6, 1]);
  assert.deepEqual([...observations.slice(8, 16)], [1, 0, 0, 0, 0, 0, 0, 0]);
  assert.throws(() => fillDDGIEnvironmentMisses(observations, [0, 2], () => [1, 1, 1]), /flags/);
  assert.throws(() => fillDDGIEnvironmentMisses(observations, [0, 1], () => [-1, 0, 0]), /non-negative/);
});


test("DDGI atlas packs SH directional distance moments and relocated probe positions", () => {
  const grid = new ProbeGrid({ dimensions: [1, 1, 1], origin: [2, 3, 4], spacing: 2 });
  const volume = new ProbeVolume(grid, {
    visibilityMoments: new Float32Array(Array.from({ length: 18 }, (_, index) => index - 4)),
    relocations: new Float32Array([0.25, -0.5, 0.75])
  });
  const packed = packDDGIProbeAtlas(volume);
  assert.equal(packed.momentDepth, 15);
  assert.equal(packed.hasVisibilityMoments, true);
  assert.deepEqual(
    [...packed.relocationsData.slice(0, 4)].map(halfFloatToFloat),
    [0.25, -0.5, 0.75, 1]
  );
  assert.deepEqual(
    [...packed.momentsData.slice(4, 8)].map(halfFloatToFloat),
    [-4, -3, -2, -1]
  );
});

test("DDGI CPU volume evaluates SH directional moments from GPU readback", () => {
  const grid = new ProbeGrid({ dimensions: [1, 1, 1] });
  const moments = new Float32Array(18);
  moments[0] = 1 / 0.2820947918;
  moments[1] = 1 / 0.2820947918;
  const volume = new ProbeVolume(grid, { visibilityMoments: moments });
  const sampled = volume.sampleCoefficients([0.5, 0, 0]);
  assert.ok(sampled);
});
