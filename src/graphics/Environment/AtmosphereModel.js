export function createAtmosphereModel({
  groundRadius = 6_360_000,
  atmosphereHeight = 100_000,
  rayleighScaleHeight = 8_000,
  mieScaleHeight = 1_200,
  rayleighScattering = [5.802e-6, 13.558e-6, 33.1e-6],
  mieScattering = 21e-6,
  mieAbsorption = 1.2e-6,
  ozoneAbsorption = [0.5e-6, 1.1e-6, 0.24e-6],
  ozonePeakAltitude = 25_000,
  ozoneHalfWidth = 15_000,
  integrationSteps = 96
} = {}) {
  if (![groundRadius, atmosphereHeight, rayleighScaleHeight, mieScaleHeight,
    mieScattering, mieAbsorption, ozonePeakAltitude, ozoneHalfWidth].every(Number.isFinite) ||
    groundRadius <= 0 || atmosphereHeight <= 0 || rayleighScaleHeight <= 0 ||
    mieScaleHeight <= 0 || mieScattering < 0 || mieAbsorption < 0 ||
    ozonePeakAltitude < 0 || ozonePeakAltitude > atmosphereHeight ||
    ozoneHalfWidth <= 0 || ozoneHalfWidth > atmosphereHeight) {
    throw new RangeError("Atmosphere radii, scale heights, ozone profile and scattering values are invalid.");
  }
  if (!Array.isArray(rayleighScattering) || rayleighScattering.length !== 3 ||
      rayleighScattering.some(value => !Number.isFinite(value) || value < 0)) {
    throw new TypeError("Rayleigh scattering must be a non-negative RGB triplet.");
  }
  if (!Array.isArray(ozoneAbsorption) || ozoneAbsorption.length !== 3 ||
      ozoneAbsorption.some(value => !Number.isFinite(value) || value < 0 || value > 1e-3)) {
    throw new TypeError("Ozone absorption must be a finite non-negative RGB triplet in m^-1.");
  }
  if (!Number.isInteger(integrationSteps) || integrationSteps < 4 || integrationSteps > 256) {
    throw new RangeError("Atmosphere integrationSteps must be an integer from 4 to 256.");
  }
  return Object.freeze({
    groundRadius,
    atmosphereRadius: groundRadius + atmosphereHeight,
    atmosphereHeight,
    rayleighScaleHeight,
    mieScaleHeight,
    rayleighScattering: Object.freeze([...rayleighScattering]),
    mieScattering,
    mieAbsorption,
    ozoneAbsorption: Object.freeze([...ozoneAbsorption]),
    ozonePeakAltitude,
    ozoneHalfWidth,
    integrationSteps
  });
}

export function evaluateOzoneDensity(altitude, peakAltitude = 25_000, halfWidth = 15_000) {
  if (![altitude, peakAltitude, halfWidth].every(Number.isFinite) ||
      altitude < 0 || peakAltitude < 0 || halfWidth <= 0) {
    throw new RangeError("Ozone density profile inputs are invalid.");
  }
  return Math.max(0, 1 - Math.abs(altitude - peakAltitude) / halfWidth);
}

export function distanceToAtmosphereBoundary(radius, mu, boundaryRadius) {
  if (![radius, mu, boundaryRadius].every(Number.isFinite) ||
      radius <= 0 || boundaryRadius < radius || mu < -1 || mu > 1) {
    throw new RangeError("Atmosphere ray intersection inputs are invalid.");
  }
  const discriminant = radius * radius * (mu * mu - 1) + boundaryRadius * boundaryRadius;
  if (discriminant <= 0) return 0;
  return Math.max(0, -radius * mu + Math.sqrt(discriminant));
}

export function rayIntersectsGroundBeforeAtmosphere(model, radius, mu, atmosphereDistance) {
  if (!model || !Number.isFinite(radius) || !Number.isFinite(mu) ||
      !Number.isFinite(atmosphereDistance) || mu < -1 || mu > 1) {
    throw new TypeError("Ground intersection requires a valid atmosphere model and ray.");
  }
  if (mu >= 0) return false;
  const groundRadius = model.groundRadius;
  const discriminant = radius * radius * (mu * mu - 1) + groundRadius * groundRadius;
  if (discriminant <= 0) return false;
  const groundDistance = -radius * mu - Math.sqrt(discriminant);
  return groundDistance > 0 && groundDistance < atmosphereDistance;
}

export function integrateAtmosphereTransmittance(model, mu, altitude, steps = model?.integrationSteps) {
  if (!model || !Number.isFinite(mu) || mu < -1 || mu > 1 ||
      !Number.isFinite(altitude) || altitude < 0 || altitude > model.atmosphereHeight) {
    throw new RangeError("Atmosphere transmittance sample coordinates are invalid.");
  }
  if (!Number.isInteger(steps) || steps < 4 || steps > 256) {
    throw new RangeError("Atmosphere integration steps must be from 4 to 256.");
  }
  const radius = model.groundRadius + altitude;
  const distance = distanceToAtmosphereBoundary(radius, mu, model.atmosphereRadius);
  if (distance <= 0 || rayIntersectsGroundBeforeAtmosphere(model, radius, mu, distance)) {
    return [0, 0, 0];
  }

  const stepLength = distance / steps;
  let opticalDepthRayleigh = 0;
  let opticalDepthMie = 0;
  let opticalDepthOzone = 0;
  for (let step = 0; step < steps; step += 1) {
    const sampleDistance = (step + 0.5) * stepLength;
    const sampleRadius = Math.sqrt(
      radius * radius + sampleDistance * sampleDistance +
      2 * radius * sampleDistance * mu
    );
    const sampleAltitude = Math.max(0, sampleRadius - model.groundRadius);
    opticalDepthRayleigh += Math.exp(-sampleAltitude / model.rayleighScaleHeight) * stepLength;
    opticalDepthMie += Math.exp(-sampleAltitude / model.mieScaleHeight) * stepLength;
    opticalDepthOzone += evaluateOzoneDensity(
      sampleAltitude, model.ozonePeakAltitude, model.ozoneHalfWidth
    ) * stepLength;
  }

  return model.rayleighScattering.map((coefficient, channel) =>
    Math.exp(
      -coefficient * opticalDepthRayleigh -
      (model.mieScattering + model.mieAbsorption) * opticalDepthMie -
      model.ozoneAbsorption[channel] * opticalDepthOzone
    )
  );
}
