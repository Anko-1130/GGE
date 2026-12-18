export function calculateCascadeSplits(near, far, cascadeCount = 4, lambda = 0.65) {
  if (!(near > 0) || !(far > near) || !Number.isFinite(near) || !Number.isFinite(far)) {
    throw new RangeError("Cascade range requires finite 0 < near < far.");
  }
  if (!Number.isInteger(cascadeCount) || cascadeCount < 1 || cascadeCount > 8) {
    throw new RangeError("Cascade count must be an integer from 1 to 8.");
  }
  if (!Number.isFinite(lambda) || lambda < 0 || lambda > 1) throw new RangeError("Cascade lambda must be in [0, 1].");
  const splits = [];
  for (let index = 1; index <= cascadeCount; index += 1) {
    const ratio = index / cascadeCount;
    const logarithmic = near * (far / near) ** ratio;
    const uniform = near + (far - near) * ratio;
    splits.push(lambda * logarithmic + (1 - lambda) * uniform);
  }
  splits[splits.length - 1] = far;
  return splits;
}

export function createCascadeShadowConfig({ near, far, cascades = 4, lambda = 0.65, resolution = 2048 } = {}) {
  if (!Number.isInteger(resolution) || resolution < 256 || (resolution & (resolution - 1)) !== 0) {
    throw new RangeError("Shadow resolution must be a power of two and at least 256.");
  }
  return Object.freeze({
    near, far, cascades, lambda, resolution,
    splits: Object.freeze(calculateCascadeSplits(near, far, cascades, lambda))
  });
}

export function stabilizeCascadeCenter(center, worldRadius, resolution) {
  if (!center || center.length !== 2 || center.some((value) => !Number.isFinite(value))) {
    throw new TypeError("Cascade center must be a finite vec2.");
  }
  if (!(worldRadius > 0) || !Number.isFinite(worldRadius)) throw new RangeError("Cascade radius must be finite and positive.");
  if (!Number.isInteger(resolution) || resolution < 1) throw new RangeError("Cascade resolution must be a positive integer.");
  const worldUnitsPerTexel = (worldRadius * 2) / resolution;
  return Object.freeze(center.map((value) => Math.round(value / worldUnitsPerTexel) * worldUnitsPerTexel));
}