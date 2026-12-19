import { createLayeredPhysicalMaterial } from "./createLayeredPhysicalMaterial.js";
import {
  evaluateSnowACEScg,
  evaluateIceACEScg,
  evaluateIceAbsorptionCoefficient,
  evaluateIceRefractiveIndex
} from "../Environment/CryosphereOptics.js";

function clampUnit(value) {
  return Math.max(0, Math.min(1, value));
}

export function createSnowMaterial(options = {}) {
  const grainRadiusMm = options.grainRadiusMm ?? 0.2;
  const impurityPpm = options.impurityPpm ?? 0;
  const iceAbsorptionScale = options.iceAbsorptionScale ?? 1;
  const asymmetry = options.asymmetry ?? 0.82;
  const color = evaluateSnowACEScg({ grainRadiusMm, impurityPpm, iceAbsorptionScale, asymmetry })
    .map(clampUnit);
  const grainScattering = 1 / (2 * grainRadiusMm * 0.001) * (1 - asymmetry);
  const material = createLayeredPhysicalMaterial({
    color,
    roughness: options.roughness ?? 0.88,
    sheen: options.sheen ?? 0.12,
    sheenColor: [0.78, 0.88, 1],
    sheenRoughness: 0.82,
    clearcoat: options.clearcoat ?? 0.04,
    clearcoatRoughness: 0.32,
    sss: {
      color: [0.72, 0.86, 1],
      scale: 5,
      attenuation: 0.08,
      sigmaA: [0.28 * iceAbsorptionScale, 0.09 * iceAbsorptionScale, 0.025 * iceAbsorptionScale],
      sigmaS: [grainScattering, grainScattering * 0.93, grainScattering * 0.84],
      anisotropy: Math.max(-0.9, Math.min(0.9, asymmetry)),
      thickness: options.thicknessMeters ?? 0.08
    }
  });
  material.name = options.name ?? "GGE Spectral Snow";
  material.userData.ggeCryosphere = Object.freeze({
    type: "snow",
    opticalModel: "spectral two-stream snow albedo with grain-size reduced scattering",
    grainRadiusMm,
    impurityPpm,
    asymmetry,
    scatteringCoefficient: grainScattering,
    spectralColorACEScg: Object.freeze(color)
  });
  return material;
}

export function createIceMaterial(options = {}) {
  const thicknessMeters = options.thicknessMeters ?? 0.25;
  const ior = options.ior ?? evaluateIceRefractiveIndex(550);
  const color = evaluateIceACEScg(thicknessMeters).map(clampUnit);
  const absorption = [610, 550, 460].map(wavelength =>
    evaluateIceAbsorptionCoefficient(wavelength)
  );
  const material = createLayeredPhysicalMaterial({
    color,
    roughness: options.roughness ?? 0.075,
    metalness: 0,
    ior,
    clearcoat: options.clearcoat ?? 0.92,
    clearcoatRoughness: options.clearcoatRoughness ?? 0.045,
    transmission: options.transmission ?? 0.96,
    thickness: thicknessMeters,
    attenuationColor: color,
    attenuationDistance: Math.max(thicknessMeters, 0.01),
    dispersion: options.dispersion ?? 0.035
  });
  material.name = options.name ?? "GGE Dispersive Clear Ice";
  material.userData.ggeCryosphere = Object.freeze({
    type: "ice",
    opticalModel: "wavelength-dependent Cauchy IOR and bulk absorption",
    thicknessMeters,
    refractiveIndex: ior,
    absorptionRGB: Object.freeze(absorption),
    spectralColorACEScg: Object.freeze(color)
  });
  return material;
}
