const EPSILON = 1e-8;

function requireFiniteNonNegative(value, label) {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(label + " must be finite and non-negative.");
}
function requireRandom(value) {
  if (!Number.isFinite(value) || value < 0 || value >= 1) throw new RangeError("Reservoir random value must be in [0, 1).");
}
export function createReservoir() {
  return { sample: null, weightSum: 0, sampleCount: 0, targetPdf: 0 };
}
export function updateReservoir(reservoir, sample, weight, targetPdf, multiplicity = 1, random = Math.random()) {
  if (!reservoir || typeof reservoir !== "object") throw new TypeError("A reservoir object is required.");
  requireFiniteNonNegative(weight, "Reservoir candidate weight");
  requireFiniteNonNegative(targetPdf, "Reservoir target density");
  if (!Number.isSafeInteger(multiplicity) || multiplicity < 1) {
    throw new RangeError("Reservoir candidate multiplicity must be a positive safe integer.");
  }
  requireRandom(random);
  if (!Number.isFinite(reservoir.weightSum) || reservoir.weightSum < 0 ||
      !Number.isSafeInteger(reservoir.sampleCount) || reservoir.sampleCount < 0 ||
      !Number.isFinite(reservoir.targetPdf) || reservoir.targetPdf < 0) {
    throw new TypeError("Reservoir state is invalid.");
  }
  if (multiplicity > Number.MAX_SAFE_INTEGER - reservoir.sampleCount) {
    throw new RangeError("Reservoir sample multiplicity overflowed.");
  }
  const nextWeightSum = reservoir.weightSum + weight;
  if (!Number.isFinite(nextWeightSum)) throw new RangeError("Reservoir weight sum overflowed.");
  if (weight > 0 && nextWeightSum > 0 && random < weight / nextWeightSum) {
    reservoir.sample = sample;
    reservoir.targetPdf = targetPdf;
  }
  reservoir.weightSum = nextWeightSum;
  reservoir.sampleCount += multiplicity;
  return reservoir;
}
export function mergeReservoir(reservoir, source, currentTargetPdf, random = Math.random()) {
  if (!source || typeof source !== "object") throw new TypeError("A source reservoir is required.");
  requireFiniteNonNegative(currentTargetPdf, "Current target density");
  if (source.sample === null || source.weightSum <= 0 || source.sampleCount < 1 ||
      !Number.isFinite(source.weightSum) || !Number.isSafeInteger(source.sampleCount) ||
      !Number.isFinite(source.targetPdf) || source.targetPdf <= EPSILON) return reservoir;
  const reuseWeight = currentTargetPdf * source.weightSum / source.targetPdf;
  if (!Number.isFinite(reuseWeight)) throw new RangeError("Reused reservoir weight overflowed.");
  return updateReservoir(reservoir, source.sample, reuseWeight, currentTargetPdf, source.sampleCount, random);
}
export function capReservoirMultiplicity(reservoir, maximumSampleCount) {
  if (!reservoir || typeof reservoir !== "object") throw new TypeError("A reservoir object is required.");
  if (!Number.isSafeInteger(maximumSampleCount) || maximumSampleCount < 1) {
    throw new RangeError("Maximum reservoir sample count must be a positive safe integer.");
  }
  if (!Number.isSafeInteger(reservoir.sampleCount) || reservoir.sampleCount < 0 ||
      !Number.isFinite(reservoir.weightSum) || reservoir.weightSum < 0) {
    throw new TypeError("Reservoir state is invalid.");
  }
  if (reservoir.sampleCount > maximumSampleCount) {
    reservoir.weightSum *= maximumSampleCount / reservoir.sampleCount;
    reservoir.sampleCount = maximumSampleCount;
  }
  return reservoir;
}
export function finalizeReservoir(reservoir) {
  if (!reservoir || typeof reservoir !== "object") throw new TypeError("A reservoir object is required.");
  if (reservoir.sample === null || reservoir.weightSum <= 0 || reservoir.sampleCount < 1 ||
      !Number.isFinite(reservoir.weightSum) || !Number.isSafeInteger(reservoir.sampleCount) ||
      !Number.isFinite(reservoir.targetPdf) || reservoir.targetPdf <= EPSILON) return null;
  return Object.freeze({
    sample: reservoir.sample,
    normalization: reservoir.weightSum / (reservoir.sampleCount * reservoir.targetPdf),
    weightSum: reservoir.weightSum,
    sampleCount: reservoir.sampleCount,
    targetPdf: reservoir.targetPdf
  });
}
