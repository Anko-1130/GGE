const CIE_MIN_NM = 360;
const CIE_MAX_NM = 830;
const PLANCK_SECOND_RADIATION = 1.438776877e-2;

// XYZ(D60) to ACES AP1 (ACEScg). Spectral integration remains linear-light;
// ACES 2 is still the one final display rendering transform.
const XYZ_TO_AP1 = Object.freeze([
  Object.freeze([1.6410233797, -0.3248032942, -0.2364246952]),
  Object.freeze([-0.6636628587, 1.6153315917, 0.0167563477]),
  Object.freeze([0.0117218943, -0.0082844420, 0.9883948585])
]);

function finiteRange(value, label, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(label + " must be finite and in [" + min + ", " + max + "].");
  }
  return value;
}

function asymmetricGaussian(wavelengthNm, mean, left, right) {
  const scale = wavelengthNm < mean ? left : right;
  const x = (wavelengthNm - mean) * scale;
  return Math.exp(-0.5 * x * x);
}

/** Wyman-style analytic fit to the CIE 1931 2-degree colour matching functions. */
export function evaluateCIE1931ColorMatchingFunctions(wavelengthNm) {
  finiteRange(wavelengthNm, "Wavelength", CIE_MIN_NM, CIE_MAX_NM);
  const x =
    0.362 * asymmetricGaussian(wavelengthNm, 442.0, 0.0624, 0.0374) +
    1.056 * asymmetricGaussian(wavelengthNm, 599.8, 0.0264, 0.0323) -
    0.065 * asymmetricGaussian(wavelengthNm, 501.1, 0.0490, 0.0382);
  const y =
    0.821 * asymmetricGaussian(wavelengthNm, 568.8, 0.0213, 0.0247) +
    0.286 * asymmetricGaussian(wavelengthNm, 530.9, 0.0613, 0.0322);
  const z =
    1.217 * asymmetricGaussian(wavelengthNm, 437.0, 0.0845, 0.0278) +
    0.681 * asymmetricGaussian(wavelengthNm, 459.0, 0.0385, 0.0725);
  return Object.freeze([Math.max(x, 0), Math.max(y, 0), Math.max(z, 0)]);
}

export function planckSpectralRadiance(wavelengthNm, temperatureKelvin) {
  finiteRange(wavelengthNm, "Blackbody wavelength", CIE_MIN_NM, CIE_MAX_NM);
  finiteRange(temperatureKelvin, "Blackbody temperature", 500, 50000);
  const wavelengthMeters = wavelengthNm * 1e-9;
  const exponent = PLANCK_SECOND_RADIATION / (wavelengthMeters * temperatureKelvin);
  if (exponent > 700) return 0;
  return 1 / (wavelengthMeters ** 5 * Math.expm1(exponent));
}

export function xyzToACEScg(xyz) {
  if ((!Array.isArray(xyz) && !ArrayBuffer.isView(xyz)) || xyz.length !== 3 ||
      Array.from(xyz).some(value => !Number.isFinite(value))) {
    throw new TypeError("XYZ input must contain three finite values.");
  }
  return XYZ_TO_AP1.map(row => row.reduce((sum, coefficient, index) =>
    sum + coefficient * xyz[index], 0
  ));
}

function validateSampling(options) {
  const startNm = options.startNm ?? 380;
  const endNm = options.endNm ?? 780;
  const stepNm = options.stepNm ?? 5;
  finiteRange(startNm, "Spectrum start wavelength", CIE_MIN_NM, CIE_MAX_NM);
  finiteRange(endNm, "Spectrum end wavelength", CIE_MIN_NM, CIE_MAX_NM);
  if (endNm <= startNm) throw new RangeError("Spectrum end wavelength must be greater than its start.");
  if (!Number.isFinite(stepNm) || stepNm < 1 || stepNm > 20) {
    throw new RangeError("Spectral sampling step must be in [1, 20] nm.");
  }
  return { startNm, endNm, stepNm };
}

/** Integrates a spectral power distribution to XYZ with optional Y normalization. */
export function integrateSpectrumToXYZ(spectrum, options = {}) {
  if (typeof spectrum !== "function") throw new TypeError("Spectrum must be a wavelength function.");
  const { startNm, endNm, stepNm } = validateSampling(options);
  const normalizeY = options.normalizeY ?? true;
  if (typeof normalizeY !== "boolean") throw new TypeError("normalizeY must be boolean.");
  const xyz = [0, 0, 0];
  for (let wavelength = startNm; wavelength <= endNm + 1e-7; wavelength += stepNm) {
    const power = spectrum(wavelength);
    if (!Number.isFinite(power) || power < 0) {
      throw new RangeError("Spectral power must be finite and non-negative.");
    }
    const cmf = evaluateCIE1931ColorMatchingFunctions(wavelength);
    const trapezoid = wavelength === startNm || wavelength >= endNm - 1e-7 ? 0.5 : 1;
    for (let channel = 0; channel < 3; channel += 1) {
      xyz[channel] += power * cmf[channel] * trapezoid * stepNm;
    }
  }
  if (normalizeY) {
    if (!(xyz[1] > 1e-20)) throw new RangeError("Spectrum has no visible photopic energy.");
    const scale = 1 / xyz[1];
    for (let channel = 0; channel < 3; channel += 1) xyz[channel] *= scale;
  }
  return Object.freeze(xyz);
}

/** Converts a reflectance spectrum under a blackbody daylight illuminant into ACEScg. */
export function spectralReflectanceToACEScg(reflectance, {
  illuminantTemperature = 6000,
  startNm = 380,
  endNm = 780,
  stepNm = 5
} = {}) {
  if (typeof reflectance !== "function") throw new TypeError("Reflectance must be a wavelength function.");
  finiteRange(illuminantTemperature, "Illuminant temperature", 2000, 12000);
  const denominator = [0, 0, 0];
  const numerator = [0, 0, 0];
  for (let wavelength = startNm; wavelength <= endNm + 1e-7; wavelength += stepNm) {
    const value = reflectance(wavelength);
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError("Spectral reflectance must be in [0, 1].");
    }
    const illuminant = planckSpectralRadiance(wavelength, illuminantTemperature);
    const cmf = evaluateCIE1931ColorMatchingFunctions(wavelength);
    const trapezoid = wavelength === startNm || wavelength >= endNm - 1e-7 ? 0.5 : 1;
    for (let channel = 0; channel < 3; channel += 1) {
      const weight = illuminant * cmf[channel] * trapezoid * stepNm;
      numerator[channel] += value * weight;
      denominator[channel] += weight;
    }
  }
  if (!(denominator[1] > 0)) throw new RangeError("Illuminant has no visible photopic energy.");
  const xyz = numerator.map((value, channel) => value / denominator[1]);
  return Object.freeze(xyzToACEScg(xyz));
}

/** Returns a unit-Y ACEScg chromaticity for a blackbody radiator. */
export function blackbodyToACEScg(temperatureKelvin, sampling = {}) {
  const xyz = integrateSpectrumToXYZ(
    wavelength => planckSpectralRadiance(wavelength, temperatureKelvin),
    sampling
  );
  return Object.freeze(xyzToACEScg(xyz));
}

export function evaluateRayleighScattering(wavelengthNm, referenceCoefficient = 13.558e-6, referenceWavelengthNm = 550) {
  finiteRange(wavelengthNm, "Rayleigh wavelength", 360, 830);
  finiteRange(referenceCoefficient, "Rayleigh reference coefficient", 0, 1);
  finiteRange(referenceWavelengthNm, "Rayleigh reference wavelength", 360, 830);
  return referenceCoefficient * (referenceWavelengthNm / wavelengthNm) ** 4;
}

export function createRayleighRGB(referenceCoefficient = 13.558e-6) {
  return Object.freeze([
    evaluateRayleighScattering(610, referenceCoefficient),
    evaluateRayleighScattering(550, referenceCoefficient),
    evaluateRayleighScattering(460, referenceCoefficient)
  ]);
}

const XYZ_TO_LINEAR_SRGB = Object.freeze([
  Object.freeze([3.2409699419, -1.5373831776, -0.4986107603]),
  Object.freeze([-0.9692436363, 1.8759675015, 0.0415550574]),
  Object.freeze([0.0556300797, -0.2039769589, 1.0569715142])
]);

export function xyzToLinearSRGB(xyz) {
  if ((!Array.isArray(xyz) && !ArrayBuffer.isView(xyz)) || xyz.length !== 3 ||
      Array.from(xyz).some(value => !Number.isFinite(value))) {
    throw new TypeError("XYZ input must contain three finite values.");
  }
  return Object.freeze(XYZ_TO_LINEAR_SRGB.map(row => Math.max(0,
    row.reduce((sum, coefficient, index) => sum + coefficient * xyz[index], 0)
  )));
}

/**
 * Solar-disc colour from a 5778 K photosphere attenuated by wavelength-dependent
 * Rayleigh, aerosol and broad visible ozone extinction. Elevation uses local
 * geometric radians; returned RGB is scene-linear sRGB with unit photopic Y.
 */
export function solarSpectrumToLinearSRGB({
  temperatureKelvin = 5778,
  solarElevationRadians = Math.PI / 2,
  aerosolOpticalDepth = 0.025
} = {}) {
  finiteRange(temperatureKelvin, "Solar effective temperature", 3500, 7000);
  finiteRange(solarElevationRadians, "Solar elevation", -Math.PI / 2, Math.PI / 2);
  finiteRange(aerosolOpticalDepth, "Aerosol optical depth", 0, 4);
  const elevationDegrees = Math.max(-5, solarElevationRadians * 180 / Math.PI);
  const effectiveElevation = Math.max(0.5, elevationDegrees) * Math.PI / 180;
  const denominator = Math.sin(effectiveElevation) +
    0.50572 * Math.pow(elevationDegrees + 6.07995, -1.6364);
  const airMass = Math.min(40, 1 / Math.max(denominator, 1e-4));
  const xyz = integrateSpectrumToXYZ(wavelengthNm => {
    const rayleighDepth = evaluateRayleighScattering(wavelengthNm, 13.558e-6, 550) * 8000;
    const aerosolDepth = aerosolOpticalDepth * (550 / wavelengthNm) ** 0.15;
    const ozoneBand = Math.exp(-0.5 * ((wavelengthNm - 600) / 55) ** 2);
    const ozoneDepth = 4.5e-7 * ozoneBand * 15000;
    const transmission = Math.exp(-airMass * (rayleighDepth + aerosolDepth + ozoneDepth));
    return planckSpectralRadiance(wavelengthNm, temperatureKelvin) * transmission;
  });
  return xyzToLinearSRGB(xyz);
}
