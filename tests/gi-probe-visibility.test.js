import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateProbeVisibility,
  probeToPointVector
} from "../src/graphics/GI/ProbeVisibility.js";

test("probe visibility is fully visible before the mean distance", () => {
  assert.equal(evaluateProbeVisibility({
    distance: 1,
    meanDistance: 2,
    meanSquaredDistance: 4.5
  }), 1);
});

test("probe visibility decreases behind a narrow distance distribution", () => {
  const near = evaluateProbeVisibility({
    distance: 2.1,
    meanDistance: 2,
    meanSquaredDistance: 4.01,
    bias: 0,
    minimumVariance: 1e-6
  });
  const far = evaluateProbeVisibility({
    distance: 5,
    meanDistance: 2,
    meanSquaredDistance: 4.01,
    bias: 0,
    minimumVariance: 1e-6
  });
  assert.ok(near > far);
  assert.ok(far >= 0 && far <= 1);
});

test("visibility bias prevents self-occlusion near the probe mean", () => {
  const result = evaluateProbeVisibility({
    distance: 2.05,
    meanDistance: 2,
    meanSquaredDistance: 4.001,
    bias: 0.1
  });
  assert.equal(result, 1);
});

test("visibility input rejects invalid moments and parameters", () => {
  assert.throws(() => evaluateProbeVisibility({
    distance: 1, meanDistance: 2, meanSquaredDistance: -1
  }), RangeError);
  assert.throws(() => evaluateProbeVisibility({
    distance: 1, meanDistance: 2, meanSquaredDistance: 4, lightLeakReduction: 1
  }), RangeError);
});

test("probe-to-point vector returns normalized direction and distance", () => {
  assert.deepEqual(probeToPointVector([1, 2, 3], [4, 6, 3]), {
    direction: [0.6, 0.8, 0],
    distance: 5
  });
});

test("probe-to-point vector handles coincident positions", () => {
  assert.deepEqual(probeToPointVector([1, 2, 3], [1, 2, 3]), {
    direction: [0, 0, 0],
    distance: 0
  });
});
