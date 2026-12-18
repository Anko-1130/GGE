export function createVSMParameters({ radius = 5, sigma = 2.2, minimumVariance = 0.00002, lightBleedReduction = 0.18 } = {}) {
  if (!Number.isInteger(radius) || radius < 0 || radius > 7) {
    throw new RangeError("VSM blur radius must be an integer from 0 to 7.");
  }
  if (!Number.isFinite(sigma) || sigma <= 0) throw new RangeError("VSM sigma must be finite and positive.");
  if (!Number.isFinite(minimumVariance) || minimumVariance <= 0) {
    throw new RangeError("VSM minimum variance must be finite and positive.");
  }
  if (!Number.isFinite(lightBleedReduction) || lightBleedReduction < 0 || lightBleedReduction >= 1) {
    throw new RangeError("VSM light bleed reduction must be in [0, 1).");
  }
  const weights = new Float32Array(15);
  let total = 0;
  for (let offset = -radius; offset <= radius; offset += 1) {
    const weight = Math.exp(-(offset * offset) / (2 * sigma * sigma));
    weights[offset + 7] = weight;
    total += weight;
  }
  if (total <= 0) throw new Error("VSM Gaussian kernel has zero total weight.");
  for (let index = 0; index < weights.length; index += 1) weights[index] /= total;
  return Object.freeze({
    radius, sigma, weights, minimumVariance, lightBleedReduction
  });
}

export function evaluateVSMVisibility(receiverDepth, moments, {
  minimumVariance = 0.00002,
  lightBleedReduction = 0.18
} = {}) {
  if (!Number.isFinite(receiverDepth) || receiverDepth < 0 || receiverDepth > 1) {
    throw new RangeError("VSM receiver depth must be in [0, 1].");
  }
  if (!moments || moments.length < 2 || !Number.isFinite(moments[0]) || !Number.isFinite(moments[1])) {
    throw new TypeError("VSM moments must contain two finite values.");
  }
  if (!Number.isFinite(minimumVariance) || minimumVariance <= 0) {
    throw new RangeError("VSM minimum variance must be positive.");
  }
  if (!Number.isFinite(lightBleedReduction) || lightBleedReduction < 0 || lightBleedReduction >= 1) {
    throw new RangeError("VSM light bleed reduction must be in [0, 1).");
  }
  const mean = moments[0];
  const secondMoment = moments[1];
  const variance = Math.max(secondMoment - mean * mean, minimumVariance);
  if (receiverDepth <= mean) return 1;
  const difference = receiverDepth - mean;
  const probability = variance / (variance + difference * difference);
  const remapped = (probability - lightBleedReduction) / (1 - lightBleedReduction);
  return Math.max(0, Math.min(1, remapped));
}