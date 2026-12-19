import { ACES2_TARGETS } from "../Color/ACES2Parameters.js";
import { createPhysicalCameraModel } from "../Optics/PhysicalCameraModel.js";
import { createLensSystem } from "../Optics/LensSystem.js";

const DEFAULT_CAMERA = Object.freeze({
  focalLengthMm: 50,
  focusDistanceMeters: 5,
  fNumber: 2.8,
  sensorHeightMm: 24,
  circleOfConfusionMm: 0.03,
  apertureBlades: 9,
  apertureRotationRadians: 0,
  anamorphicSqueeze: 1
});

export const DEFAULT_HDR_PIPELINE_CONFIG = Object.freeze({
  exposure: 1,
  target: "rec709",
  bloom: Object.freeze({
    enabled: true,
    strength: 0.42,
    radius: 0.48,
    threshold: 1.05,
    smoothWidth: 0.08,
    resolutionScale: 0.5
  }),
  optics: Object.freeze({
    camera: DEFAULT_CAMERA,
    dof: Object.freeze({ enabled: false, focalLengthRangeMeters: 1, bokehScale: 1 }),
    airy: Object.freeze({
      enabled: false,
      wavelengthsNm: Object.freeze([650, 550, 450]),
      extentInAiryRadii: 3,
      maxRadiusPixels: 16
    }),
    lensFlare: Object.freeze({
      enabled: false,
      ghostTint: Object.freeze([1, 1, 1]),
      threshold: 0.5,
      ghostSamples: 4,
      ghostSpacing: 0.25,
      ghostAttenuationFactor: 25,
      downSampleRatio: 4
    }),
    chromaticAberration: Object.freeze({ enabled: false, strength: 0.002, scale: 1.1 }),
    lensSystem: Object.freeze({
      enabled: false,
      surfaces: Object.freeze([]),
      sensorWidthMm: 36,
      sensorHeightMm: 24,
      focalLengthMm: 50,
      backDistanceMm: 8,
      lutResolution: 32,
      intensity: 1
    })
  })
});

function finiteInRange(value, name, minimum, maximum) {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(name + " must be finite and in [" + minimum + ", " + maximum + "].");
  }
  return value;
}

function objectOption(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(name + " must be an object.");
  }
  return value;
}

function enabledOption(source, fallback, name) {
  const enabled = source.enabled ?? fallback;
  if (typeof enabled !== "boolean") throw new TypeError(name + " enabled must be boolean.");
  return enabled;
}

function createOpticsConfig(source = {}) {
  objectOption(source, "Optics options");
  const cameraSource = objectOption(source.camera ?? {}, "Physical camera options");
  const camera = Object.freeze({
    focalLengthMm: finiteInRange(cameraSource.focalLengthMm ?? 50, "Camera focal length", 4, 600),
    focusDistanceMeters: finiteInRange(cameraSource.focusDistanceMeters ?? 5, "Camera focus distance", 0.01, 100000),
    fNumber: finiteInRange(cameraSource.fNumber ?? 2.8, "Camera f-number", 0.7, 64),
    sensorHeightMm: finiteInRange(cameraSource.sensorHeightMm ?? 24, "Camera sensor height", 1, 100),
    circleOfConfusionMm: finiteInRange(cameraSource.circleOfConfusionMm ?? 0.03, "Camera circle of confusion", 0.001, 1),
    apertureBlades: cameraSource.apertureBlades ?? 9,
    apertureRotationRadians: cameraSource.apertureRotationRadians ?? 0,
    anamorphicSqueeze: finiteInRange(cameraSource.anamorphicSqueeze ?? 1, "Camera anamorphic squeeze", 0.25, 4)
  });
  createPhysicalCameraModel({ ...camera, imageHeightPixels: 1080 });

  const dofSource = objectOption(source.dof ?? {}, "Depth-of-field options");
  const dof = Object.freeze({
    enabled: enabledOption(dofSource, false, "Depth of field"),
    focalLengthRangeMeters: finiteInRange(dofSource.focalLengthRangeMeters ?? 1, "DoF focal-length range", 0.001, 10000),
    bokehScale: finiteInRange(dofSource.bokehScale ?? 1, "DoF bokeh scale", 0, 32)
  });

  const airySource = objectOption(source.airy ?? {}, "Airy diffraction options");
  const wavelengths = airySource.wavelengthsNm ?? [650, 550, 450];
  if (!Array.isArray(wavelengths) || wavelengths.length !== 3) {
    throw new TypeError("Airy wavelengthsNm must contain red, green and blue wavelengths.");
  }
  const airy = Object.freeze({
    enabled: enabledOption(airySource, false, "Airy diffraction"),
    wavelengthsNm: Object.freeze(wavelengths.map((value, index) =>
      finiteInRange(value, "Airy wavelength " + index, 360, 830)
    )),
    extentInAiryRadii: finiteInRange(airySource.extentInAiryRadii ?? 3, "Airy PSF extent", 1, 8),
    maxRadiusPixels: finiteInRange(airySource.maxRadiusPixels ?? 16, "Airy maximum radius", 1, 32)
  });
  if (!Number.isInteger(airy.maxRadiusPixels)) throw new RangeError("Airy maximum radius must be an integer.");

  const flareSource = objectOption(source.lensFlare ?? {}, "Lens-flare options");
  const tintInput = flareSource.ghostTint ?? [1, 1, 1];
  if (!Array.isArray(tintInput) || tintInput.length !== 3) {
    throw new TypeError("Lens-flare ghostTint must be an RGB triplet.");
  }
  const ghostSamples = flareSource.ghostSamples ?? 4;
  if (!Number.isSafeInteger(ghostSamples) || ghostSamples < 1 || ghostSamples > 16) {
    throw new RangeError("Lens-flare ghostSamples must be an integer in [1, 16].");
  }
  const lensFlare = Object.freeze({
    enabled: enabledOption(flareSource, false, "Lens flare"),
    ghostTint: Object.freeze(tintInput.map((value, index) =>
      finiteInRange(value, "Lens-flare ghostTint " + index, 0, 8)
    )),
    threshold: finiteInRange(flareSource.threshold ?? 0.5, "Lens-flare threshold", 0, 8),
    ghostSamples,
    ghostSpacing: finiteInRange(flareSource.ghostSpacing ?? 0.25, "Lens-flare ghost spacing", 0, 1),
    ghostAttenuationFactor: finiteInRange(flareSource.ghostAttenuationFactor ?? 25, "Lens-flare attenuation", 0.1, 1000),
    downSampleRatio: finiteInRange(flareSource.downSampleRatio ?? 4, "Lens-flare downsample ratio", 1, 16)
  });

  const aberrationSource = objectOption(source.chromaticAberration ?? {}, "Chromatic-aberration options");
  const chromaticAberration = Object.freeze({
    enabled: enabledOption(aberrationSource, false, "Chromatic aberration"),
    strength: finiteInRange(aberrationSource.strength ?? 0.002, "Chromatic-aberration strength", 0, 0.05),
    scale: finiteInRange(aberrationSource.scale ?? 1.1, "Chromatic-aberration scale", 0.5, 2)
  });
  const lensSource = objectOption(source.lensSystem ?? {}, "Physical lens-system options");
  const lensEnabled = enabledOption(lensSource, false, "Physical lens system");
  let lensSystem;
  if (lensEnabled) {
    const prescription = createLensSystem(lensSource);
    lensSystem = Object.freeze({
      enabled: true,
      ...prescription,
      intensity: finiteInRange(lensSource.intensity ?? 1, "Physical lens ghost intensity", 0, 128)
    });
  } else {
    lensSystem = Object.freeze({
      enabled: false,
      surfaces: Object.freeze([]),
      sensorWidthMm: finiteInRange(lensSource.sensorWidthMm ?? 36, "Lens sensor width", 1, 100),
      sensorHeightMm: finiteInRange(lensSource.sensorHeightMm ?? 24, "Lens sensor height", 1, 100),
      focalLengthMm: finiteInRange(lensSource.focalLengthMm ?? 50, "Lens focal length", 4, 600),
      backDistanceMm: finiteInRange(lensSource.backDistanceMm ?? 8, "Lens back distance", 0.1, 100),
      lutResolution: lensSource.lutResolution ?? 32,
      intensity: finiteInRange(lensSource.intensity ?? 1, "Physical lens ghost intensity", 0, 128)
    });
    if (!Number.isSafeInteger(lensSystem.lutResolution) ||
        lensSystem.lutResolution < 8 || lensSystem.lutResolution > 128) {
      throw new RangeError("Lens ghost LUT resolution must be an integer in [8, 128].");
    }
  }

  return Object.freeze({ camera, dof, airy, lensFlare, chromaticAberration, lensSystem });
}

export function createHDRPipelineConfig(options = {}) {
  objectOption(options, "HDR pipeline options");
  const exposure = finiteInRange(options.exposure ?? 1, "HDR exposure", 0.01, 32);
  const target = options.target ?? "rec709";
  if (!Object.prototype.hasOwnProperty.call(ACES2_TARGETS, target)) {
    throw new RangeError("Unsupported ACES 2 display target: " + target);
  }
  const bloomSource = objectOption(options.bloom ?? {}, "Bloom options");
  const enabled = enabledOption(bloomSource, true, "Bloom");
  const bloom = Object.freeze({
    enabled,
    strength: finiteInRange(bloomSource.strength ?? 0.42, "Bloom strength", 0, 8),
    radius: finiteInRange(bloomSource.radius ?? 0.48, "Bloom radius", 0, 1),
    threshold: finiteInRange(bloomSource.threshold ?? 1.05, "Bloom threshold", 0, 64),
    smoothWidth: finiteInRange(bloomSource.smoothWidth ?? 0.08, "Bloom smoothWidth", 0.001, 8),
    resolutionScale: finiteInRange(bloomSource.resolutionScale ?? 0.5, "Bloom resolutionScale", 0.125, 1)
  });
  const optics = createOpticsConfig(options.optics ?? {});
  return Object.freeze({ exposure, target, bloom, optics });
}
