export function normalizeSunDirection(direction) {
  if (!Array.isArray(direction) || direction.length !== 3 || direction.some(value => !Number.isFinite(value))) {
    throw new TypeError("Sun direction must be a finite vec3.");
  }
  const length = Math.hypot(...direction);
  if (length <= 1e-12) throw new RangeError("Sun direction cannot be zero.");
  return direction.map(value => value / length);
}

export function calculateMoonDirection(sunDirection, moonPhase = 0.5) {
  const sun = normalizeSunDirection(sunDirection);
  if (!Number.isFinite(moonPhase) || moonPhase < 0 || moonPhase > 1) {
    throw new RangeError("Moon phase must be in [0, 1].");
  }
  // Match the WGSL sky's east-up-north basis: cross(sun, north).
  let tangent = [sun[1], -sun[0], 0];
  let length = Math.hypot(...tangent);
  if (length <= 1e-8) {
    tangent = [0, sun[2], -sun[1]];
    length = 1;
  }
  tangent = tangent.map(value => value / length);
  const angle = moonPhase * Math.PI * 2;
  return normalizeSunDirection(sun.map((value, index) =>
    value * Math.cos(angle) + tangent[index] * Math.sin(angle)
  ));
}

export function createSkyViewParameters({
  sunDirection = [0, 0.92, 0.392],
  solarIrradiance = 20,
  mieG = 0.8,
  integrationSteps = 128,
  cameraAltitude = 1200,
  groundAlbedo = 0.18,
  moonPhase = 0.5,
  airglowIntensity = 0.025,
  auroraIntensity = 0,
  lightPollution = 0,
  starIntensity = 1,
  galacticIntensity = 1,
  zodiacalIntensity = 0.035,
  timeSeconds = 0,
  solarSpectrum = [1, 1, 1]
} = {}) {
  const normalizedSunDirection = normalizeSunDirection(sunDirection);
  const ranges = [
    ["solarIrradiance", solarIrradiance, 0, 1000],
    ["mieG", mieG, 0, 0.98],
    ["cameraAltitude", cameraAltitude, 0, 100_000],
    ["groundAlbedo", groundAlbedo, 0, 1],
    ["moonPhase", moonPhase, 0, 1],
    ["airglowIntensity", airglowIntensity, 0, 4],
    ["auroraIntensity", auroraIntensity, 0, 16],
    ["lightPollution", lightPollution, 0, 16],
    ["starIntensity", starIntensity, 0, 16],
    ["galacticIntensity", galacticIntensity, 0, 16],
    ["zodiacalIntensity", zodiacalIntensity, 0, 4],
    ["timeSeconds", timeSeconds, 0, 1e9]
  ];
  for (const [name, value, min, max] of ranges) {
    if (!Number.isFinite(value) || value < min || value > max) {
      const displayName = name === "groundAlbedo" ? "Ground albedo" : name;
      throw new RangeError(displayName + " must be finite and in [" + min + ", " + max + "].");
    }
  }
  if (!Array.isArray(solarSpectrum) || solarSpectrum.length !== 3 ||
      solarSpectrum.some(value => !Number.isFinite(value) || value < 0 || value > 4)) {
    throw new RangeError("Solar spectrum must be a finite non-negative linear RGB triplet in [0, 4].");
  }
  if (!Number.isInteger(integrationSteps) || integrationSteps < 4 || integrationSteps > 256) {
    throw new RangeError("Sky view integrationSteps must be from 4 to 256.");
  }
  return Object.freeze({
    sunDirection: Object.freeze(normalizedSunDirection),
    solarIrradiance,
    mieG,
    integrationSteps,
    cameraAltitude,
    groundAlbedo,
    moonPhase,
    airglowIntensity,
    auroraIntensity,
    lightPollution,
    starIntensity,
    galacticIntensity,
    zodiacalIntensity,
    timeSeconds,
    solarSpectrum: Object.freeze([...solarSpectrum])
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

/** Solar direction in local east-up-north coordinates. */
export function calculateSolarDirection(timeOfDayHours, latitudeDegrees = 35.68, dayOfYear = 172) {
  if (!Number.isFinite(timeOfDayHours) || timeOfDayHours < 0 || timeOfDayHours >= 24) {
    throw new RangeError("Time of day must be in [0, 24).");
  }
  if (!Number.isFinite(latitudeDegrees) || latitudeDegrees < -90 || latitudeDegrees > 90) {
    throw new RangeError("Latitude must be in [-90, 90].");
  }
  if (!Number.isInteger(dayOfYear) || dayOfYear < 1 || dayOfYear > 366) {
    throw new RangeError("Day of year must be an integer in [1, 366].");
  }
  const radians = Math.PI / 180;
  const latitude = latitudeDegrees * radians;
  const declination = 23.439281 * radians *
    Math.sin((2 * Math.PI * (284 + dayOfYear)) / 365);
  const hourAngle = (timeOfDayHours - 12) * Math.PI / 12;
  const east = -Math.cos(declination) * Math.sin(hourAngle);
  const up = Math.sin(latitude) * Math.sin(declination) +
    Math.cos(latitude) * Math.cos(declination) * Math.cos(hourAngle);
  const north = Math.cos(latitude) * Math.sin(declination) -
    Math.sin(latitude) * Math.cos(declination) * Math.cos(hourAngle);
  return normalizeSunDirection([east, up, north]);
}
