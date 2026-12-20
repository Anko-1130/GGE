import {
  Color,
  LinearSRGBColorSpace,
  MeshPhysicalMaterial
} from "three";
import { createPhysicalMaterialConfig } from "../Materials/PhysicalMaterialConfig.js";
import { installWebGLParallaxOcclusion } from "./WebGLParallaxOcclusion.js";

const MAP_PROPERTIES = Object.freeze({
  albedo: "map",
  normal: "normalMap",
  roughness: "roughnessMap",
  metalness: "metalnessMap",
  ao: "aoMap",
  clearcoat: "clearcoatMap",
  clearcoatRoughness: "clearcoatRoughnessMap",
  clearcoatNormal: "clearcoatNormalMap",
  sheenColor: "sheenColorMap",
  sheenRoughness: "sheenRoughnessMap",
  anisotropy: "anisotropyMap",
  iridescence: "iridescenceMap",
  iridescenceThickness: "iridescenceThicknessMap",
  transmission: "transmissionMap",
  thickness: "thicknessMap"
});
const AUXILIARY_MAPS = new Set(["height", "microColor", "microRoughness"]);

function linearColor(values) {
  return new Color().setRGB(values[0], values[1], values[2], LinearSRGBColorSpace);
}

function validateMaps(maps = {}) {
  if (!maps || typeof maps !== "object" || Array.isArray(maps)) {
    throw new TypeError("WebGL physical material maps must be an object.");
  }
  const output = {};
  for (const [name, texture] of Object.entries(maps)) {
    if (!Object.hasOwn(MAP_PROPERTIES, name) && !AUXILIARY_MAPS.has(name)) {
      throw new RangeError(
        "WebGL physical material map '" + name +
        "' requires a dedicated backend implementation and cannot be silently ignored."
      );
    }
    if (!texture?.isTexture) {
      throw new TypeError("WebGL physical material map '" + name + "' must be a Three.js Texture.");
    }
    output[name] = texture;
  }
  return output;
}

function validateMicroDetail(options, maps) {
  if (options === undefined || options === null) {
    if (maps.microColor || maps.microRoughness) {
      throw new TypeError("WebGL microdetail maps require microDetail settings.");
    }
    return null;
  }
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("WebGL microDetail must be an object.");
  }
  const micro = {
    uvScale: options.uvScale ?? 8,
    colorStrength: options.colorStrength ?? 0.2,
    roughnessStrength: options.roughnessStrength ?? 0.35
  };
  if (!Number.isFinite(micro.uvScale) || micro.uvScale <= 0 || micro.uvScale > 256) {
    throw new RangeError("WebGL microdetail uvScale must be in (0, 256].");
  }
  for (const [name, value] of [["colorStrength", micro.colorStrength], ["roughnessStrength", micro.roughnessStrength]]) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError("WebGL microdetail " + name + " must be in [0, 1].");
    }
  }
  if (micro.colorStrength > 0 && !maps.microColor) {
    throw new TypeError("WebGL microdetail colorStrength requires maps.microColor.");
  }
  if (micro.roughnessStrength > 0 && !maps.microRoughness) {
    throw new TypeError("WebGL microdetail roughnessStrength requires maps.microRoughness.");
  }
  return Object.freeze(micro);
}

/**
 * WebGL 2 physical material construction using Three.js' WebGL GLSL material
 * pipeline. POM and microdetail are separate GLSL material extensions; they do
 * not route through or reuse the WebGPU NodeMaterial/TSL implementation.
 */
export function createWebGLPhysicalMaterial(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("WebGL physical material options must be an object.");
  }

  const config = createPhysicalMaterialConfig(options);
  const maps = validateMaps(options.maps);
  const microDetail = validateMicroDetail(options.microDetail, maps);
  const parallax = options.parallax ?? null;
  if (microDetail && parallax === null) {
    throw new TypeError("WebGL microDetail currently requires parallax settings so its shared surface UV is defined.");
  }
  if (parallax !== null) {
    if (!parallax || typeof parallax !== "object" || Array.isArray(parallax)) {
      throw new TypeError("WebGL parallax settings must be an object or null.");
    }
    if (!maps.height) throw new TypeError("WebGL POM requires maps.height.");
    if (!["albedo", "normal", "roughness", "metalness"].some(name => maps[name])) {
      throw new TypeError("WebGL POM requires at least one aligned albedo, normal, roughness or metalness map.");
    }
  } else if (maps.height) {
    throw new TypeError("WebGL maps.height is accepted only when parallax settings are enabled.");
  }

  const material = new MeshPhysicalMaterial({
    color: linearColor(config.color),
    metalness: config.metalness,
    roughness: config.roughness,
    ior: config.ior,
    specularIntensity: config.specularIntensity,
    clearcoat: config.clearcoat,
    clearcoatRoughness: config.clearcoatRoughness,
    sheen: config.sheen,
    sheenColor: linearColor(config.sheenColor),
    sheenRoughness: config.sheenRoughness,
    anisotropy: config.anisotropy,
    anisotropyRotation: config.anisotropyRotation,
    iridescence: config.iridescence,
    iridescenceIOR: config.iridescenceIOR,
    iridescenceThicknessMinimum: config.iridescenceThicknessMinimum,
    iridescenceThicknessMaximum: config.iridescenceThicknessMaximum,
    transmission: config.transmission,
    thickness: config.thickness,
    attenuationColor: linearColor(config.attenuationColor),
    attenuationDistance: config.attenuationDistance,
    dispersion: config.dispersion
  });

  for (const [name, property] of Object.entries(MAP_PROPERTIES)) {
    if (maps[name]) material[property] = maps[name];
  }

  if (parallax !== null) {
    installWebGLParallaxOcclusion(material, {
      heightMap: maps.height,
      options: parallax,
      microDetail,
      microColorMap: maps.microColor,
      microRoughnessMap: maps.microRoughness
    });
  }

  material.envMapIntensity = 1;
  material.userData.ggeBackend = "webgl2";
  material.userData.ggePhysicalMaterial = Object.freeze({
    model: "three-r187-webgl-mesh-physical-material",
    nativeGLSL: true,
    energyAwareBRDF: true,
    layers: Object.freeze({
      base: true,
      clearcoat: config.clearcoat > 0,
      sheen: config.sheen > 0,
      anisotropy: config.anisotropy > 0,
      iridescence: config.iridescence > 0,
      transmission: config.transmission > 0
    }),
    maps: Object.freeze(Object.keys(maps)),
    parallaxOcclusion: parallax !== null,
    microDetail: Boolean(microDetail),
    subsurfaceProfile: config.sss
      ? Object.freeze({
        sigmaA: config.sss.sigmaA,
        sigmaS: config.sss.sigmaS,
        anisotropy: config.sss.anisotropy,
        thickness: config.sss.thickness,
        rasterImplementation: "not-integrated"
      })
      : null
  });
  return material;
}
