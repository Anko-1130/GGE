export function createReflectionConfig({
  maxDistance = 80,
  maxSteps = 96,
  thickness = 0.12,
  stride = 1,
  roughnessCutoff = 0.82,
  edgeFade = 0.12
} = {}) {
  if (!(maxDistance > 0) || !Number.isFinite(maxDistance)) throw new RangeError("Reflection maxDistance must be positive.");
  if (!Number.isInteger(maxSteps) || maxSteps < 8 || maxSteps > 512) throw new RangeError("Reflection maxSteps must be from 8 to 512.");
  if (![thickness, stride].every(Number.isFinite) || !(thickness > 0) || !(stride > 0)) throw new RangeError("Reflection thickness and stride must be finite and positive.");
  if (roughnessCutoff < 0 || roughnessCutoff > 1 || edgeFade < 0 || edgeFade > 0.5) {
    throw new RangeError("Reflection roughnessCutoff must be in [0,1] and edgeFade in [0,0.5].");
  }
  return Object.freeze({ maxDistance, maxSteps, thickness, stride, roughnessCutoff, edgeFade });
}

export function createHierarchicalStepSchedule(maxSteps, baseStride = 1) {
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || !(baseStride > 0) || !Number.isFinite(baseStride)) throw new RangeError("Invalid reflection step schedule.");
  const steps = new Float32Array(maxSteps);
  let distance = 0;
  let stride = baseStride;
  for (let index = 0; index < maxSteps; index += 1) {
    distance += stride;
    steps[index] = distance;
    if ((index & 3) === 3) stride *= 1.5;
  }
  return steps;
}