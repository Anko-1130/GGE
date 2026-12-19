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

function finitePositive(value, name) {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(name + " must be finite and positive.");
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

  return Object.freeze({
    ...config,
    hyperfocalDistanceMeters: hyperfocalDistanceMm / 1000,
    depthOfField: Object.freeze({
      nearMeters: nearLimitMm / 1000,
      farMeters: farLimitMm === Infinity ? Infinity : farLimitMm / 1000
    }),
    circleOfConfusionPixels,
    airyDiskDiameterMicrometers
  });
}
