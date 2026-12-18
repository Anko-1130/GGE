export function createSSRParameters({
  maxDistance = 80,
  maxSteps = 96,
  thickness = 0.12,
  stride = 0.35,
  roughnessCutoff = 0.82
} = {}) {
  if (!Number.isFinite(maxDistance) || maxDistance <= 0) throw new RangeError("SSR maxDistance must be positive.");
  if (!Number.isInteger(maxSteps) || maxSteps < 8 || maxSteps > 512) throw new RangeError("SSR maxSteps must be from 8 to 512.");
  if (![thickness, stride].every(Number.isFinite) || thickness <= 0 || stride <= 0) {
    throw new RangeError("SSR thickness and stride must be finite and positive.");
  }
  if (!Number.isFinite(roughnessCutoff) || roughnessCutoff <= 0 || roughnessCutoff > 1) {
    throw new RangeError("SSR roughnessCutoff must be in (0, 1].");
  }
  return Object.freeze({ maxDistance, maxSteps, thickness, stride, roughnessCutoff });
}
