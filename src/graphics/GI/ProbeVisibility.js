const EPSILON = 1e-8;

function finiteNonNegative(value, name) {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and non-negative.`);
  }
  return value;
}

function smoothstep(edge0, edge1, value) {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Chebyshev upper-bound visibility for one DDGI probe.
 *
 * The moments must come from the probe's directional distance atlas sampled
 * along the probe-to-shading-point direction. This function intentionally
 * does not invent or approximate those moments.
 */
export function evaluateProbeVisibility({
  distance,
  meanDistance,
  meanSquaredDistance,
  bias = 0.02,
  minimumVariance = 1e-4,
  lightLeakReduction = 0.2
}) {
  finiteNonNegative(distance, "Probe distance");
  finiteNonNegative(meanDistance, "Mean probe distance");
  finiteNonNegative(meanSquaredDistance, "Mean squared probe distance");
  finiteNonNegative(bias, "Probe visibility bias");
  finiteNonNegative(minimumVariance, "Minimum probe variance");
  if (!Number.isFinite(lightLeakReduction) || lightLeakReduction < 0 || lightLeakReduction >= 1) {
    throw new RangeError("Light leak reduction must be in [0, 1).");
  }

  const biasedDistance = Math.max(0, distance - bias);
  if (biasedDistance <= meanDistance) return 1;

  const variance = Math.max(
    meanSquaredDistance - meanDistance * meanDistance,
    minimumVariance
  );
  const delta = biasedDistance - meanDistance;
  const probability = variance / (variance + delta * delta);

  // Remap the probabilistic bound to suppress the long visibility tail that
  // otherwise causes light leaks through thin walls.
  return smoothstep(lightLeakReduction, 1, probability);
}

/**
 * Direction and distance from a probe to a world-space shading point.
 */
export function probeToPointVector(probePosition, pointPosition) {
  if (!probePosition || probePosition.length !== 3 ||
      !pointPosition || pointPosition.length !== 3 ||
      [...probePosition, ...pointPosition].some((value) => !Number.isFinite(value))) {
    throw new TypeError("Probe and shading positions must be finite vec3 values.");
  }
  const x = pointPosition[0] - probePosition[0];
  const y = pointPosition[1] - probePosition[1];
  const z = pointPosition[2] - probePosition[2];
  const distance = Math.hypot(x, y, z);
  if (distance <= EPSILON) return { direction: [0, 0, 0], distance: 0 };
  return { direction: [x / distance, y / distance, z / distance], distance };
}
