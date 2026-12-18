export function normalizeSunDirection(direction) {
  if (!Array.isArray(direction) || direction.length !== 3 || direction.some((value) => !Number.isFinite(value))) {
    throw new TypeError("Sun direction must be a finite vec3.");
  }
  const length = Math.hypot(...direction);
  if (length <= 1e-12) throw new RangeError("Sun direction cannot be zero.");
  return direction.map((value) => value / length);
}

export function createSkyViewParameters({
  sunDirection = [0, 0.92, 0.392],
  solarIrradiance = 20,
  mieG = 0.8,
  integrationSteps = 48,
  cameraAltitude = 1200
} = {}) {
  const normalizedSunDirection = normalizeSunDirection(sunDirection);
  if (!Number.isFinite(solarIrradiance) || solarIrradiance < 0) {
    throw new RangeError("Solar irradiance must be finite and non-negative.");
  }
  if (!Number.isFinite(mieG) || mieG < 0 || mieG > 0.98) {
    throw new RangeError("Mie anisotropy must be in [0, 0.98].");
  }
  if (!Number.isInteger(integrationSteps) || integrationSteps < 4 || integrationSteps > 256) {
    throw new RangeError("Sky view integrationSteps must be from 4 to 256.");
  }
  if (!Number.isFinite(cameraAltitude) || cameraAltitude < 0) {
    throw new RangeError("Camera altitude must be non-negative.");
  }
  return Object.freeze({
    sunDirection: Object.freeze(normalizedSunDirection),
    solarIrradiance,
    mieG,
    integrationSteps,
    cameraAltitude
  });
}

export function getSkyViewDirectionFromEquirectangularUV(u, v) {
  if (![u, v].every(Number.isFinite) || u < 0 || u > 1 || v < 0 || v > 1) {
    throw new RangeError("Equirectangular UV coordinates must be finite values in [0, 1].");
  }
  const azimuth = (u - 0.5) * Math.PI * 2;
  const mu = Math.cos(v * Math.PI);
  const horizontal = Math.sqrt(Math.max(0, 1 - mu * mu));
  return [
    horizontal * Math.cos(azimuth),
    mu,
    horizontal * Math.sin(azimuth)
  ];
}
