export const DDGI_PROBE_CLASS = Object.freeze({
  INACTIVE: 0,
  ACTIVE: 1,
  NEEDS_RELOCATION: 2,
  NEEDS_CLASSIFICATION: 3
});

function finite(value, name) {
  if (!Number.isFinite(value)) throw new TypeError(`${name} must be finite.`);
  return value;
}

export function classifyDDGIProbe({
  validRayFraction,
  minimumDistance,
  relocationThreshold,
  minimumValidRayFraction = 0.1
}) {
  for (const [value, name] of [
    [validRayFraction, "validRayFraction"],
    [minimumDistance, "minimumDistance"],
    [relocationThreshold, "relocationThreshold"],
    [minimumValidRayFraction, "minimumValidRayFraction"]
  ]) finite(value, name);
  if (validRayFraction < 0 || validRayFraction > 1 ||
      minimumValidRayFraction < 0 || minimumValidRayFraction > 1 ||
      minimumDistance < 0 || relocationThreshold < 0) {
    throw new RangeError("DDGI classification inputs are outside their valid ranges.");
  }
  if (validRayFraction < minimumValidRayFraction) return DDGI_PROBE_CLASS.INACTIVE;
  if (minimumDistance < relocationThreshold) return DDGI_PROBE_CLASS.NEEDS_RELOCATION;
  return DDGI_PROBE_CLASS.ACTIVE;
}

export function computeDDGIRelocation({
  currentOffset,
  closestDirection,
  closestDistance,
  targetDistance,
  maximumOffset
}) {
  if ((!Array.isArray(currentOffset) && !ArrayBuffer.isView(currentOffset)) ||
      (!Array.isArray(closestDirection) && !ArrayBuffer.isView(closestDirection)) ||
      currentOffset.length !== 3 || closestDirection.length !== 3) {
    throw new TypeError("DDGI relocation vectors must be vec3 values.");
  }
  const values = [...currentOffset, ...closestDirection, closestDistance, targetDistance, maximumOffset];
  if (values.some((value) => !Number.isFinite(value))) throw new TypeError("DDGI relocation values must be finite.");
  if (closestDistance < 0 || targetDistance < 0 || maximumOffset < 0) {
    throw new RangeError("DDGI relocation distances must be non-negative.");
  }
  const length = Math.hypot(...closestDirection);
  if (length <= 1e-8 || closestDistance >= targetDistance) return [...currentOffset];
  const correction = targetDistance - closestDistance;
  const candidate = [...currentOffset].map((value, axis) =>
    value - closestDirection[axis] / length * correction
  );
  const candidateLength = Math.hypot(...candidate);
  if (candidateLength <= maximumOffset || candidateLength <= 1e-8) return candidate;
  return candidate.map((value) => value * maximumOffset / candidateLength);
}

export function blendDDGIProbeHistory(previous, current, hysteresis) {
  if ((!ArrayBuffer.isView(previous) && !Array.isArray(previous)) ||
      (!ArrayBuffer.isView(current) && !Array.isArray(current)) ||
      previous.length !== current.length || current.length === 0) {
    throw new TypeError("DDGI history buffers must have matching non-empty lengths.");
  }
  if (!Number.isFinite(hysteresis) || hysteresis < 0 || hysteresis >= 1) {
    throw new RangeError("DDGI hysteresis must be in [0, 1).");
  }
  const result = new Float32Array(current.length);
  for (let index = 0; index < current.length; index += 1) {
    if (!Number.isFinite(previous[index]) || !Number.isFinite(current[index])) {
      throw new TypeError("DDGI history values must be finite.");
    }
    result[index] = previous[index] * hysteresis + current[index] * (1 - hysteresis);
  }
  return result;
}

export function createDDGIUpdatePlan(probeCount, {
  irradianceResolution = 8,
  distanceResolution = 16,
  irradianceHysteresis = 0.97,
  distanceHysteresis = 0.9,
  relocationThreshold = 0.2,
  maximumRelocation = 0.5
} = {}) {
  if (!Number.isInteger(probeCount) || probeCount < 1) throw new RangeError("DDGI requires at least one probe.");
  if (!Number.isInteger(irradianceResolution) || irradianceResolution < 4 ||
      !Number.isInteger(distanceResolution) || distanceResolution < 4) {
    throw new RangeError("DDGI atlas resolutions must be integers of at least 4.");
  }
  for (const [value, name] of [
    [irradianceHysteresis, "irradianceHysteresis"],
    [distanceHysteresis, "distanceHysteresis"]
  ]) {
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw new RangeError(`${name} must be in [0, 1).`);
  }
  if (!Number.isFinite(relocationThreshold) || relocationThreshold < 0 ||
      !Number.isFinite(maximumRelocation) || maximumRelocation < 0) {
    throw new RangeError("DDGI relocation settings must be non-negative.");
  }
  return Object.freeze({
    probeCount,
    irradianceResolution,
    distanceResolution,
    irradianceHysteresis,
    distanceHysteresis,
    relocationThreshold,
    maximumRelocation,
    updateStages: Object.freeze([
      "capture-directional-distance",
      "classify-probes",
      "relocate-probes",
      "integrate-irradiance-sh9",
      "update-directional-distance-moments",
      "temporal-hysteresis",
      "publish-atlases"
    ])
  });
}


/**
 * Replace explicitly marked environment-miss rays with sky radiance while
 * preserving unmarked capture data. DDGI observation layout is:
 * direction.xyz, normalizedDistance, linearRadiance.rgb, validFlag.
 */
export function fillDDGIEnvironmentMisses(observations, missMask, sampleEnvironmentRadiance) {
  if (!(observations instanceof Float32Array) || observations.length === 0 ||
      observations.length % 8 !== 0) {
    throw new TypeError("DDGI observations must be a non-empty Float32Array of eight-float ray records.");
  }
  const rayCount = observations.length / 8;
  if ((!Array.isArray(missMask) && !ArrayBuffer.isView(missMask)) ||
      missMask.length !== rayCount) {
    throw new TypeError("DDGI environment miss mask must contain one flag per ray.");
  }
  if (typeof sampleEnvironmentRadiance !== "function") {
    throw new TypeError("DDGI environment radiance sampler must be a function.");
  }

  const result = new Float32Array(observations);
  for (let ray = 0; ray < rayCount; ray += 1) {
    const miss = missMask[ray];
    if (miss !== 0 && miss !== 1 && miss !== false && miss !== true) {
      throw new RangeError("DDGI environment miss mask flags must be boolean or 0/1.");
    }
    if (!miss) continue;

    const offset = ray * 8;
    const direction = [result[offset], result[offset + 1], result[offset + 2]];
    if (!direction.every(Number.isFinite)) {
      throw new TypeError("DDGI environment miss direction must be finite.");
    }
    const length = Math.hypot(...direction);
    if (length <= 1e-8 || Math.abs(length - 1) > 1e-3) {
      throw new RangeError("DDGI environment miss direction must be normalized.");
    }

    const radiance = sampleEnvironmentRadiance(direction);
    if ((!Array.isArray(radiance) && !ArrayBuffer.isView(radiance)) ||
        radiance.length !== 3 || [...radiance].some((value) => !Number.isFinite(value) || value < 0)) {
      throw new TypeError("DDGI environment sampler must return finite non-negative linear RGB radiance.");
    }

    result[offset + 3] = 1;
    result[offset + 4] = radiance[0];
    result[offset + 5] = radiance[1];
    result[offset + 6] = radiance[2];
    result[offset + 7] = 1;
  }
  return result;
}
