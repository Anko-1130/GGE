import test from "node:test";
import assert from "node:assert/strict";
import { ProbeGrid } from "../src/graphics/GI/ProbeGrid.js";
import { ProbeVolume } from "../src/graphics/GI/ProbeVolume.js";

test("probe interpolation uses directional visibility to reject occluded probes", () => {
  const grid = new ProbeGrid({ origin: [0, 0, 0], spacing: 1, dimensions: [2, 1, 1] });
  const volume = new ProbeVolume(grid);
  volume.setProbe(0, 0, 0, new Float32Array(27).fill(1));
  volume.setProbe(1, 0, 0, new Float32Array(27).fill(3));

  const coefficients = volume.sampleCoefficients([0.5, 0, 0], {
    visibilitySampler(index) {
      return index === 0
        ? { meanDistance: 0, meanSquaredDistance: 0 }
        : { meanDistance: 1, meanSquaredDistance: 1 };
    },
    visibilityBias: 0,
    minimumVariance: 1e-6,
    lightLeakReduction: 0.2
  });

  assert.ok(coefficients);
  for (const coefficient of coefficients) assert.ok(Math.abs(coefficient - 3) < 1e-5);
});

test("probe interpolation remains unchanged without a visibility sampler", () => {
  const grid = new ProbeGrid({ origin: [0, 0, 0], spacing: 1, dimensions: [2, 1, 1] });
  const volume = new ProbeVolume(grid);
  volume.setProbe(0, 0, 0, new Float32Array(27).fill(1));
  volume.setProbe(1, 0, 0, new Float32Array(27).fill(3));

  const coefficients = volume.sampleCoefficients([0.5, 0, 0]);
  for (const coefficient of coefficients) assert.ok(Math.abs(coefficient - 2) < 1e-5);
});
