const DEFAULTS = Object.freeze({
  color: [0.8, 0.8, 0.8],
  metalness: 0,
  roughness: 0.4,
  ior: 1.5,
  specularIntensity: 1,
  clearcoat: 0,
  clearcoatRoughness: 0.1,
  sheen: 0,
  sheenColor: [1, 1, 1],
  sheenRoughness: 0.5,
  anisotropy: 0,
  anisotropyRotation: 0,
  iridescence: 0,
  iridescenceIOR: 1.3,
  iridescenceThicknessMinimum: 100,
  iridescenceThicknessMaximum: 400,
  transmission: 0,
  thickness: 0,
  attenuationColor: [1, 1, 1],
  attenuationDistance: Infinity,
  dispersion: 0
});

function bounded(value, name, minimum = 0, maximum = 1) {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(name + " must be finite and in [" + minimum + ", " + maximum + "].");
  }
  return value;
}

function positive(value, name, { allowZero = false, allowInfinity = false } = {}) {
  if (allowInfinity && value === Infinity) return value;
  if (!Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    throw new RangeError(name + " must be " + (allowZero ? "finite and non-negative." : "finite and positive."));
  }
  return value;
}

function colorTriplet(value, name) {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new TypeError(name + " must be a three-channel linear RGB array.");
  }
  return Object.freeze(value.map((channel) => bounded(channel, name + " channel")));
}

function coefficientTriplet(value, name) {
  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== 3 ||
      Array.from(value).some(channel => !Number.isFinite(channel) || channel < 0 ||
        channel > 1e6 || !Number.isFinite(Math.fround(channel)))) {
    throw new TypeError(name + " must contain three finite non-negative float32 coefficients.");
  }
  return Object.freeze(Array.from(value));
}

/**
 * Validated, linear-light material descriptor for MeshPhysicalNodeMaterial.
 * Raster SSS uses r187's direct-translucency preview. The same profile also
 * carries explicit sigmaA/sigmaS/g coefficients for the path tracer's
 * geometry-constrained random-walk BSSRDF transport.
 */
export function createPhysicalMaterialConfig(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Physical material options must be an object.");
  }
  const values = { ...DEFAULTS, ...options };
  const config = {
    color: colorTriplet(values.color, "Base color"),
    metalness: bounded(values.metalness, "Metalness"),
    roughness: bounded(values.roughness, "Roughness"),
    ior: bounded(values.ior, "Index of refraction", 1, 2.333),
    specularIntensity: bounded(values.specularIntensity, "Specular intensity"),
    clearcoat: bounded(values.clearcoat, "Clearcoat"),
    clearcoatRoughness: bounded(values.clearcoatRoughness, "Clearcoat roughness"),
    sheen: bounded(values.sheen, "Sheen"),
    sheenColor: colorTriplet(values.sheenColor, "Sheen color"),
    sheenRoughness: bounded(values.sheenRoughness, "Sheen roughness"),
    anisotropy: bounded(values.anisotropy, "Anisotropy"),
    anisotropyRotation: values.anisotropyRotation,
    iridescence: bounded(values.iridescence, "Iridescence"),
    iridescenceIOR: bounded(values.iridescenceIOR, "Iridescence IOR", 1, 2.333),
    iridescenceThicknessMinimum: positive(values.iridescenceThicknessMinimum, "Minimum iridescence thickness", { allowZero: true }),
    iridescenceThicknessMaximum: positive(values.iridescenceThicknessMaximum, "Maximum iridescence thickness", { allowZero: true }),
    transmission: bounded(values.transmission, "Transmission"),
    thickness: positive(values.thickness, "Optical thickness", { allowZero: true }),
    attenuationColor: colorTriplet(values.attenuationColor, "Attenuation color"),
    attenuationDistance: positive(values.attenuationDistance, "Attenuation distance", { allowInfinity: true }),
    dispersion: bounded(values.dispersion, "Dispersion")
  };
  if (!Number.isFinite(config.anisotropyRotation)) {
    throw new TypeError("Anisotropy rotation must be finite radians.");
  }
  if (config.iridescenceThicknessMaximum < config.iridescenceThicknessMinimum) {
    throw new RangeError("Maximum iridescence thickness must not be below the minimum.");
  }
  if (options.sss !== undefined && options.sss !== null) {
    if (!options.sss || typeof options.sss !== "object" || Array.isArray(options.sss)) {
      throw new TypeError("SSS settings must be an object or null.");
    }
    if (config.metalness > 0) {
      throw new RangeError("Subsurface scattering is only valid for dielectric material profiles.");
    }
    const sss = options.sss;
    const sigmaA = coefficientTriplet(sss.sigmaA ?? [0.001, 0.004, 0.01], "SSS absorption coefficients");
    const sigmaS = coefficientTriplet(sss.sigmaS ?? [2, 1.5, 1], "SSS scattering coefficients");
    if (sigmaS.every(value => value <= 0)) {
      throw new RangeError("Random-walk BSSRDF requires at least one positive scattering coefficient.");
    }
    config.sss = Object.freeze({
      color: colorTriplet(sss.color ?? [1, 0.35, 0.22], "SSS color"),
      distortion: bounded(sss.distortion ?? 0.1, "SSS distortion"),
      ambient: bounded(sss.ambient ?? 0, "SSS ambient"),
      attenuation: positive(sss.attenuation ?? 0.1, "SSS attenuation", { allowZero: true }),
      power: positive(sss.power ?? 2, "SSS power"),
      scale: positive(sss.scale ?? 10, "SSS scale", { allowZero: true }),
      sigmaA,
      sigmaS,
      anisotropy: bounded(sss.anisotropy ?? 0.8, "SSS phase anisotropy", -0.95, 0.95),
      thickness: positive(sss.thickness ?? 1, "SSS thickness")
    });
  } else {
    config.sss = null;
  }
  return Object.freeze(config);
}
