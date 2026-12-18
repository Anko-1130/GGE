/**
 * Linear ACEScg (AP1 / D60) colorimetry helpers.
 *
 * These are working-space conversions, not the ACES 2 Output Transform.
 * Scene-linear values, including negative and >1 components, are preserved.
 */
export const ACESCG_TO_XYZ_D60 = Object.freeze([
  0.6624541811, 0.1340042065, 0.1561876870,
  0.2722287168, 0.6740817658, 0.0536895174,
  -0.0055746495, 0.0040607335, 1.0103391003
]);

export const XYZ_D60_TO_ACESCG = Object.freeze([
  1.6410233797, -0.3248032942, -0.2364246952,
  -0.6636628587, 1.6153315917, 0.0167563477,
  0.0117218943, -0.0082844420, 0.9883948585
]);

export const XYZ_D60_TO_XYZ_D65_BRADFORD = Object.freeze([
  0.98722401, -0.00611323, 0.01595329,
  -0.00759837, 1.00186148, 0.00533004,
  0.00307258, -0.00509596, 1.08168060
]);

export const XYZ_D65_TO_LINEAR_SRGB = Object.freeze([
  3.2409699419, -1.5373831776, -0.4986107603,
  -0.9692436363, 1.8759675015, 0.0415550574,
  0.0556300797, -0.2039769589, 1.0569715142
]);

export const XYZ_D65_TO_LINEAR_REC2020 = Object.freeze([
  1.7166511880, -0.3556707838, -0.2533662814,
  -0.6666843518, 1.6164812366, 0.0157685458,
  0.0176398574, -0.0427706133, 0.9421031212
]);

function assertRGB(rgb) {
  if ((!Array.isArray(rgb) && !ArrayBuffer.isView(rgb)) ||
      rgb.length !== 3 || Array.from(rgb).some((value) => !Number.isFinite(value))) {
    throw new TypeError("Color must be a finite RGB triplet.");
  }
}

function multiply3(matrix, rgb) {
  return [
    matrix[0] * rgb[0] + matrix[1] * rgb[1] + matrix[2] * rgb[2],
    matrix[3] * rgb[0] + matrix[4] * rgb[1] + matrix[5] * rgb[2],
    matrix[6] * rgb[0] + matrix[7] * rgb[1] + matrix[8] * rgb[2]
  ];
}

export function acescgToXYZD60(rgb) {
  assertRGB(rgb);
  return multiply3(ACESCG_TO_XYZ_D60, rgb);
}

export function xyzD60ToAcescg(xyz) {
  assertRGB(xyz);
  return multiply3(XYZ_D60_TO_ACESCG, xyz);
}

export function xyzD60ToXYZD65(xyz) {
  assertRGB(xyz);
  return multiply3(XYZ_D60_TO_XYZ_D65_BRADFORD, xyz);
}

export function acescgToLinearSRGB(rgb) {
  return xyzD65ToLinearSRGB(xyzD60ToXYZD65(acescgToXYZD60(rgb)));
}

export function acescgToLinearRec2020(rgb) {
  return xyzD65ToLinearRec2020(xyzD60ToXYZD65(acescgToXYZD60(rgb)));
}

export function xyzD65ToLinearSRGB(xyz) {
  assertRGB(xyz);
  return multiply3(XYZ_D65_TO_LINEAR_SRGB, xyz);
}

export function xyzD65ToLinearRec2020(xyz) {
  assertRGB(xyz);
  return multiply3(XYZ_D65_TO_LINEAR_REC2020, xyz);
}

export function linearToSRGB(value) {
  if (!Number.isFinite(value)) throw new TypeError("Linear channel must be finite.");
  const sign = Math.sign(value);
  const magnitude = Math.abs(value);
  return sign * (magnitude <= 0.0031308
    ? 12.92 * magnitude
    : 1.055 * magnitude ** (1 / 2.4) - 0.055);
}

export function sRGBToLinear(value) {
  if (!Number.isFinite(value)) throw new TypeError("sRGB channel must be finite.");
  const sign = Math.sign(value);
  const magnitude = Math.abs(value);
  return sign * (magnitude <= 0.04045
    ? magnitude / 12.92
    : ((magnitude + 0.055) / 1.055) ** 2.4);
}

// SMPTE ST 2084 / PQ. Input and output are normalized to 10,000 cd/m².
export function linearNitsToPQ(nits) {
  if (!Number.isFinite(nits) || nits < 0) throw new RangeError("PQ luminance must be finite and non-negative.");
  const m1 = 2610 / 16384;
  const m2 = 2523 / 32;
  const c1 = 3424 / 4096;
  const c2 = 2413 / 128;
  const c3 = 2392 / 128;
  const y = Math.min(nits / 10000, 1) ** m1;
  return ((c1 + c2 * y) / (1 + c3 * y)) ** m2;
}

export function pqToLinearNits(encoded) {
  if (!Number.isFinite(encoded) || encoded < 0 || encoded > 1) {
    throw new RangeError("PQ encoded value must be in [0, 1].");
  }
  const m1 = 2610 / 16384;
  const m2 = 2523 / 32;
  const c1 = 3424 / 4096;
  const c2 = 2413 / 128;
  const c3 = 2392 / 128;
  const p = encoded ** (1 / m2);
  const numerator = Math.max(p - c1, 0);
  const denominator = c2 - c3 * p;
  return 10000 * (numerator / denominator) ** (1 / m1);
}

export const DISPLAY_TARGETS = Object.freeze({
  SDR_REC709_100_NIT: Object.freeze({
    id: "sdr-rec709-100nit", gamut: "Rec.709", peakLuminanceNits: 100,
    encoding: "sRGB", renderingTransform: "ACES2-required"
  }),
  HDR_P3_1000_NIT: Object.freeze({
    id: "hdr-p3-1000nit", gamut: "P3-D65", peakLuminanceNits: 1000,
    encoding: "PQ", renderingTransform: "ACES2-required"
  }),
  HDR_REC2020_1000_NIT: Object.freeze({
    id: "hdr-rec2020-1000nit", gamut: "Rec.2020", peakLuminanceNits: 1000,
    encoding: "PQ", renderingTransform: "ACES2-required"
  })
});

export function createDisplayOutputConfig({
  target = "SDR_REC709_100_NIT",
  paperWhiteNits = 203
} = {}) {
  const preset = DISPLAY_TARGETS[target];
  if (!preset) throw new RangeError(`Unsupported display target: ${target}`);
  if (!Number.isFinite(paperWhiteNits) || paperWhiteNits <= 0 ||
      paperWhiteNits > preset.peakLuminanceNits) {
    throw new RangeError("Paper white must be positive and cannot exceed display peak luminance.");
  }
  return Object.freeze({
    ...preset,
    paperWhiteNits,
    requiresRenderingTransform: true,
    requiresGamutMapping: true
  });
}
