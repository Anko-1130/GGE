import { spectralReflectanceToACEScg } from "../Color/SpectralColorimetry.js";

const ICE_ABSORPTION = Object.freeze([
  Object.freeze([360, 0.00006]),
  Object.freeze([400, 0.00008]),
  Object.freeze([450, 0.00011]),
  Object.freeze([500, 0.00018]),
  Object.freeze([550, 0.00042]),
  Object.freeze([600, 0.0018]),
  Object.freeze([650, 0.009]),
  Object.freeze([700, 0.055]),
  Object.freeze([750, 0.28]),
  Object.freeze([780, 0.72]),
  Object.freeze([830, 2.4])
]);

function finite(value, label, minimum, maximum) {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(label + " must be finite and in [" + minimum + ", " + maximum + "].");
  }
  return value;
}

function interpolateTable(table, wavelengthNm) {
  if (wavelengthNm <= table[0][0]) return table[0][1];
  for (let index = 1; index < table.length; index += 1) {
    const upper = table[index];
    if (wavelengthNm <= upper[0]) {
      const lower = table[index - 1];
      const t = (wavelengthNm - lower[0]) / (upper[0] - lower[0]);
      return lower[1] + (upper[1] - lower[1]) * t;
    }
  }
  return table[table.length - 1][1];
}

/** Approximate visible-band absorption coefficient of clear freshwater ice, in m^-1. */
export function evaluateIceAbsorptionCoefficient(wavelengthNm) {
  return interpolateTable(ICE_ABSORPTION, finite(wavelengthNm, "Ice wavelength", 360, 830));
}

export function evaluateIceRefractiveIndex(wavelengthNm) {
  const wavelength = finite(wavelengthNm, "Ice wavelength", 360, 830) * 0.001;
  // Cauchy dispersion fit centred on visible laboratory values for hexagonal ice.
  return 1.309 + 0.00115 / (wavelength * wavelength);
}

export function evaluateDielectricFresnel(cosIncident, refractiveIndexIncident = 1, refractiveIndexTransmitted = 1.31) {
  finite(cosIncident, "Incident cosine", 0, 1);
  finite(refractiveIndexIncident, "Incident IOR", 1, 3);
  finite(refractiveIndexTransmitted, "Transmitted IOR", 1, 3);
  const sinTransmittedSquared = (refractiveIndexIncident / refractiveIndexTransmitted) ** 2 *
    Math.max(1 - cosIncident * cosIncident, 0);
  if (sinTransmittedSquared >= 1) return 1;
  const cosTransmitted = Math.sqrt(1 - sinTransmittedSquared);
  const rs = (refractiveIndexIncident * cosIncident - refractiveIndexTransmitted * cosTransmitted) /
    (refractiveIndexIncident * cosIncident + refractiveIndexTransmitted * cosTransmitted);
  const rp = (refractiveIndexTransmitted * cosIncident - refractiveIndexIncident * cosTransmitted) /
    (refractiveIndexTransmitted * cosIncident + refractiveIndexIncident * cosTransmitted);
  return 0.5 * (rs * rs + rp * rp);
}

/**
 * Two-stream semi-infinite snow reflectance. Grain-size dependent reduced
 * scattering and wavelength-dependent ice/impurity absorption control albedo.
 */
export function evaluateSnowSpectralReflectance(wavelengthNm, {
  grainRadiusMm = 0.2,
  impurityPpm = 0,
  iceAbsorptionScale = 1,
  asymmetry = 0.82
} = {}) {
  finite(wavelengthNm, "Snow wavelength", 360, 830);
  finite(grainRadiusMm, "Snow grain radius", 0.01, 5);
  finite(impurityPpm, "Snow impurity concentration", 0, 100);
  finite(iceAbsorptionScale, "Snow ice absorption scale", 0, 100);
  finite(asymmetry, "Snow scattering anisotropy", 0, 0.98);
  const grainRadiusMeters = grainRadiusMm * 0.001;
  const geometricScattering = 1 / (2 * grainRadiusMeters);
  const reducedScattering = geometricScattering * (1 - asymmetry);
  const iceAbsorption = evaluateIceAbsorptionCoefficient(wavelengthNm) * iceAbsorptionScale;
  const impurityAbsorption = impurityPpm * 0.015 * (550 / wavelengthNm) ** 1.15;
  const absorptionToScattering = 4 * (iceAbsorption + impurityAbsorption) /
    Math.max(3 * reducedScattering, 1e-8);
  const reflectance = 1 + absorptionToScattering -
    Math.sqrt(absorptionToScattering * absorptionToScattering + 2 * absorptionToScattering);
  return Math.max(0, Math.min(1, reflectance));
}

export function evaluateSnowACEScg(options = {}) {
  return spectralReflectanceToACEScg(
    wavelength => evaluateSnowSpectralReflectance(wavelength, options),
    { illuminantTemperature: 6200 }
  );
}

export function evaluateIceOpticalResponse(wavelengthNm, thicknessMeters, cosIncident = 1) {
  finite(thicknessMeters, "Ice optical thickness", 0, 1000);
  finite(cosIncident, "Ice incident cosine", 0, 1);
  const ior = evaluateIceRefractiveIndex(wavelengthNm);
  const reflectance = evaluateDielectricFresnel(cosIncident, 1, ior);
  const sinTransmitted = Math.sqrt(Math.max(1 - cosIncident * cosIncident, 0)) / ior;
  const cosTransmitted = Math.sqrt(Math.max(1 - sinTransmitted * sinTransmitted, 1e-8));
  const absorption = evaluateIceAbsorptionCoefficient(wavelengthNm);
  const bulkTransmission = Math.exp(-absorption * thicknessMeters / cosTransmitted);
  const interfaceTransmission = (1 - reflectance) ** 2;
  return Object.freeze({
    ior,
    reflectance,
    transmittance: Math.max(0, Math.min(1, interfaceTransmission * bulkTransmission)),
    absorptionCoefficient: absorption
  });
}

export function evaluateIceACEScg(thicknessMeters = 0.25) {
  finite(thicknessMeters, "Ice sample thickness", 0.001, 100);
  return spectralReflectanceToACEScg(wavelength =>
    Math.exp(-evaluateIceAbsorptionCoefficient(wavelength) * thicknessMeters),
  { illuminantTemperature: 6200 });
}

export function evaluateAnisotropicGGXDistribution(halfVector, {
  alphaTangent = 0.2,
  alphaBitangent = 0.2
} = {}) {
  if ((!Array.isArray(halfVector) && !ArrayBuffer.isView(halfVector)) ||
      halfVector.length !== 3 || Array.from(halfVector).some(value => !Number.isFinite(value))) {
    throw new TypeError("GGX half vector must contain three finite components.");
  }
  finite(alphaTangent, "GGX tangent roughness", 0.001, 1);
  finite(alphaBitangent, "GGX bitangent roughness", 0.001, 1);
  const length = Math.hypot(...halfVector);
  if (length <= 1e-8) throw new RangeError("GGX half vector cannot be zero.");
  const [x, y, z] = Array.from(halfVector, value => value / length);
  if (z <= 0) return 0;
  const denominator = (x / alphaTangent) ** 2 + (y / alphaBitangent) ** 2 + z * z;
  return 1 / Math.max(Math.PI * alphaTangent * alphaBitangent * denominator * denominator, 1e-12);
}
