import { ACES2_TARGETS } from "../Color/ACES2Parameters.js";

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
  })
});

function finiteInRange(value, name, minimum, maximum) {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be finite and in [${minimum}, ${maximum}].`);
  }
  return value;
}

export function createHDRPipelineConfig(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("HDR pipeline options must be an object.");
  }

  const exposure = finiteInRange(
    options.exposure ?? DEFAULT_HDR_PIPELINE_CONFIG.exposure,
    "HDR exposure",
    0.01,
    32
  );

  const target = options.target ?? DEFAULT_HDR_PIPELINE_CONFIG.target;
  if (!Object.prototype.hasOwnProperty.call(ACES2_TARGETS, target)) {
    throw new RangeError(`Unsupported ACES 2 display target: ${target}`);
  }

  const bloomOptions = options.bloom ?? {};
  if (!bloomOptions || typeof bloomOptions !== "object" || Array.isArray(bloomOptions)) {
    throw new TypeError("Bloom options must be an object.");
  }

  const enabled = bloomOptions.enabled ?? DEFAULT_HDR_PIPELINE_CONFIG.bloom.enabled;
  if (typeof enabled !== "boolean") throw new TypeError("Bloom enabled must be boolean.");

  const bloom = Object.freeze({
    enabled,
    strength: finiteInRange(
      bloomOptions.strength ?? DEFAULT_HDR_PIPELINE_CONFIG.bloom.strength,
      "Bloom strength",
      0,
      8
    ),
    radius: finiteInRange(
      bloomOptions.radius ?? DEFAULT_HDR_PIPELINE_CONFIG.bloom.radius,
      "Bloom radius",
      0,
      1
    ),
    threshold: finiteInRange(
      bloomOptions.threshold ?? DEFAULT_HDR_PIPELINE_CONFIG.bloom.threshold,
      "Bloom threshold",
      0,
      64
    ),
    smoothWidth: finiteInRange(
      bloomOptions.smoothWidth ?? DEFAULT_HDR_PIPELINE_CONFIG.bloom.smoothWidth,
      "Bloom smoothWidth",
      0.001,
      8
    ),
    resolutionScale: finiteInRange(
      bloomOptions.resolutionScale ?? DEFAULT_HDR_PIPELINE_CONFIG.bloom.resolutionScale,
      "Bloom resolutionScale",
      0.125,
      1
    )
  });

  return Object.freeze({ exposure, target, bloom });
}
