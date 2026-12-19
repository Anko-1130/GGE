import {
  Color,
  LinearSRGBColorSpace,
  MeshPhysicalMaterial
} from "three";
import { createPhysicalMaterialConfig } from "../Materials/PhysicalMaterialConfig.js";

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

function linearColor(values) {
  return new Color().setRGB(values[0], values[1], values[2], LinearSRGBColorSpace);
}

function validateMaps(maps = {}) {
  if (!maps || typeof maps !== "object" || Array.isArray(maps)) {
    throw new TypeError("WebGL physical material maps must be an object.");
  }
  const output = {};
  for (const [name, texture] of Object.entries(maps)) {
    if (!Object.hasOwn(MAP_PROPERTIES, name)) {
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

/**
 * WebGL 2 physical material construction using Three.js' WebGL GLSL material
 * pipeline. It is independent from the WebGPU NodeMaterial/TSL factory.
 */
export function createWebGLPhysicalMaterial(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("WebGL physical material options must be an object.");
  }
  if (options.parallax !== undefined && options.parallax !== null) {
    throw new Error("WebGL parallax occlusion mapping requires its dedicated GLSL pass and is not yet integrated.");
  }
  if (options.microDetail !== undefined && options.microDetail !== null) {
    throw new Error("WebGL microdetail blending requires its dedicated GLSL material path and is not yet integrated.");
  }

  const config = createPhysicalMaterialConfig(options);
  const maps = validateMaps(options.maps);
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
