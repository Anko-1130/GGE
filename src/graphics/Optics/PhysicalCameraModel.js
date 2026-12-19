const DEFAULTS = Object.freeze({
  focalLengthMm: 50,
  focusDistanceMeters: 5,
  fNumber: 2.8,
  sensorHeightMm: 24,
  imageHeightPixels: 1080,
  circleOfConfusionMm: 0.03,
  apertureBlades: 9,
  apertureRotationRadians: 0,
  anamorphicSqueeze: 1
});

const AIRY_FIRST_ZERO = 3.8317059702075125;

function finitePositive(value, name) {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(name + " must be finite and positive.");
}

function besselJ1(value) {
  if (!Number.isFinite(value)) throw new TypeError("Bessel J1 input must be finite.");
  if (value === 0) return 0;
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value);
  let result;
  if (x < 8) {
    const y = x * x;
    const numerator = x * (
      72362614232 +
      y * (-7895059235 +
      y * (242396853.1 +
      y * (-2972611.439 +
      y * (15704.48260 + y * -30.16036606))))
    );
    const denominator =
      144725228442 +
      y * (2300535178 +
      y * (18583304.74 +
      y * (99447.43394 +
      y * (376.9991397 + y))));
    result = numerator / denominator;
  } else {
    const z = 8 / x;
    const y = z * z;
    const phase = x - 2.356194491;
    const numerator = 1 + y * (
      0.00183105 +
      y * (-0.00003516396496 +
      y * (0.000002457520174 + y * -0.000000240337019))
    );
    const denominator =
      0.04687499995 +
      y * (-0.0002002690873 +
      y * (0.000008449199096 +
      y * (-0.00000088228987 + y * 0.000000105787412)));
    result = Math.sqrt(0.636619772 / x) *
      (Math.cos(phase) * numerator - z * Math.sin(phase) * denominator);
  }
  return sign * result;
}

export function evaluateAiryPSF(radiusPixels, airyRadiusPixels) {
  if (!Number.isFinite(radiusPixels) || radiusPixels < 0) {
    throw new RangeError("Airy PSF radius must be finite and non-negative.");
  }
  if (!Number.isFinite(airyRadiusPixels) || airyRadiusPixels <= 0) {
    throw new RangeError("Airy radius must be finite and positive.");
  }
  if (radiusPixels === 0) return 1;
  const x = AIRY_FIRST_ZERO * radiusPixels / airyRadiusPixels;
  const amplitude = 2 * besselJ1(x) / x;
  return amplitude * amplitude;
}

export function createPhysicalCameraModel(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Physical camera options must be an object.");
  }
  const config = { ...DEFAULTS, ...options };
  finitePositive(config.focalLengthMm, "Focal length");
  finitePositive(config.focusDistanceMeters, "Focus distance");
  finitePositive(config.fNumber, "F-number");
  finitePositive(config.sensorHeightMm, "Sensor height");
  finitePositive(config.imageHeightPixels, "Image height");
  finitePositive(config.circleOfConfusionMm, "Circle of confusion");
  finitePositive(config.anamorphicSqueeze, "Anamorphic squeeze");
  if (!Number.isInteger(config.imageHeightPixels)) throw new RangeError("Image height must be an integer.");
  if (!Number.isInteger(config.apertureBlades) || config.apertureBlades < 3 || config.apertureBlades > 32) {
    throw new RangeError("Aperture blade count must be an integer in [3, 32].");
  }
  if (!Number.isFinite(config.apertureRotationRadians)) throw new TypeError("Aperture rotation must be finite.");

  const focalLength = config.focalLengthMm;
  const focusDistance = config.focusDistanceMeters * 1000;
  if (focusDistance <= focalLength) {
    throw new RangeError("Focus distance must be greater than focal length.");
  }

  const hyperfocalDistanceMm =
    (focalLength * focalLength) / (config.fNumber * config.circleOfConfusionMm) + focalLength;
  const nearDenominator = hyperfocalDistanceMm + (focusDistance - focalLength);
  const farDenominator = hyperfocalDistanceMm - (focusDistance - focalLength);
  const nearLimitMm = hyperfocalDistanceMm * focusDistance / nearDenominator;
  const farLimitMm = farDenominator <= 0
    ? Infinity
    : hyperfocalDistanceMm * focusDistance / farDenominator;

  function circleOfConfusionPixels(objectDistanceMeters) {
    if (objectDistanceMeters !== Infinity &&
        (!Number.isFinite(objectDistanceMeters) || objectDistanceMeters <= 0)) {
      throw new RangeError("Object distance must be positive or Infinity.");
    }
    const objectDistance = objectDistanceMeters === Infinity ? Infinity : objectDistanceMeters * 1000;
    if (objectDistance !== Infinity && objectDistance <= focalLength) {
      throw new RangeError("Object distance must be greater than focal length.");
    }
    const sensorCoCmm = objectDistance === Infinity
      ? (focalLength * focalLength) / (config.fNumber * (focusDistance - focalLength))
      : (focalLength * focalLength * Math.abs(objectDistance - focusDistance)) /
        (config.fNumber * objectDistance * (focusDistance - focalLength));
    return sensorCoCmm * config.imageHeightPixels / config.sensorHeightMm;
  }

  function airyDiskDiameterMicrometers(wavelengthNm = 550) {
    finitePositive(wavelengthNm, "Wavelength");
    return 2.44 * (wavelengthNm / 1000) * config.fNumber;
  }

  function airyDiskDiameterPixels(wavelengthNm = 550) {
    return airyDiskDiameterMicrometers(wavelengthNm) *
      config.imageHeightPixels / (config.sensorHeightMm * 1000);
  }

  return Object.freeze({
    ...config,
    hyperfocalDistanceMeters: hyperfocalDistanceMm / 1000,
    depthOfField: Object.freeze({
      nearMeters: nearLimitMm / 1000,
      farMeters: farLimitMm === Infinity ? Infinity : farLimitMm / 1000
    }),
    circleOfConfusionPixels,
    airyDiskDiameterMicrometers,
    airyDiskDiameterPixels
  });
}

/**
 * Builds a normalized three-channel discrete Airy PSF for an ideal circular,
 * unobstructed aperture. Wavelengths are RGB ordered; weights are normalized
 * independently per channel after finite-radius truncation.
 */
export function createChromaticAiryPSFKernel(cameraModel, {
  wavelengthsNm = [650, 550, 450],
  extentInAiryRadii = 3,
  maxRadiusPixels = 16
} = {}) {
  if (!cameraModel || typeof cameraModel.airyDiskDiameterPixels !== "function") {
    throw new TypeError("A valid physical camera model is required.");
  }
  if (!Array.isArray(wavelengthsNm) || wavelengthsNm.length !== 3) {
    throw new TypeError("Airy wavelengths must be an RGB-ordered three-value array.");
  }
  wavelengthsNm.forEach((value) => finitePositive(value, "Airy wavelength"));
  if (!Number.isFinite(extentInAiryRadii) || extentInAiryRadii < 1 || extentInAiryRadii > 8) {
    throw new RangeError("Airy PSF extent must be in [1, 8] first-zero radii.");
  }
  if (!Number.isSafeInteger(maxRadiusPixels) || maxRadiusPixels < 1 || maxRadiusPixels > 32) {
    throw new RangeError("Airy PSF maximum radius must be an integer in [1, 32] pixels.");
  }

  const airyRadii = wavelengthsNm.map((wavelength) =>
    cameraModel.airyDiskDiameterPixels(wavelength) * 0.5
  );
  const maximumRadius = Math.min(
    maxRadiusPixels,
    Math.max(1, Math.ceil(Math.max(...airyRadii) * extentInAiryRadii))
  );
  const records = [];
  const channelSums = [0, 0, 0];

  for (let y = -maximumRadius; y <= maximumRadius; y += 1) {
    for (let x = -maximumRadius; x <= maximumRadius; x += 1) {
      const radius = Math.hypot(x, y);
      const channelWeights = airyRadii.map((airyRadius) => {
        if (airyRadius <= 1e-8) return radius === 0 ? 1 : 0;
        return evaluateAiryPSF(radius, airyRadius);
      });
      records.push([x, y, ...channelWeights, 0]);
      for (let channel = 0; channel < 3; channel += 1) {
        channelSums[channel] += channelWeights[channel];
      }
    }
  }

  if (channelSums.some((sum) => !Number.isFinite(sum) || sum <= 0)) {
    throw new Error("Airy PSF kernel normalization failed.");
  }

  const packed = new Float32Array(records.length * 6);
  records.forEach((record, index) => {
    const offset = index * 6;
    packed[offset] = record[0];
    packed[offset + 1] = record[1];
    packed[offset + 2] = record[2] / channelSums[0];
    packed[offset + 3] = record[3] / channelSums[1];
    packed[offset + 4] = record[4] / channelSums[2];
    packed[offset + 5] = 0;
  });

  return Object.freeze({
    records: packed,
    sampleCount: records.length,
    strideBytes: 24,
    wavelengthsNm: Object.freeze([...wavelengthsNm]),
    airyRadiiPixels: Object.freeze(airyRadii),
    radiusPixels: maximumRadius,
    truncated: Math.max(...airyRadii) * extentInAiryRadii > maxRadiusPixels
  });
}
