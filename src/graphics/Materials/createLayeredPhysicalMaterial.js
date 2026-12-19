import { Color, MeshPhysicalNodeMaterial, MeshSSSNodeMaterial } from "three/webgpu";
import {
  color,
  float,
  mix,
  normalMap,
  texture,
  uv,
  vec2,
  vec3
} from "three/tsl";
import { createPhysicalMaterialConfig } from "./PhysicalMaterialConfig.js";
import {
  createParallaxOcclusionUV,
  createParallaxOcclusionVisibility
} from "./ParallaxOcclusionNode.js";
import { positionView } from "three/tsl";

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

function validateTextureMaps(maps = {}) {
  if (!maps || typeof maps !== "object" || Array.isArray(maps)) {
    throw new TypeError("Physical material maps must be an object.");
  }
  const output = {};
  for (const [name, value] of Object.entries(maps)) {
    if (name !== "height" && name !== "microColor" && name !== "microRoughness" &&
        !Object.hasOwn(MAP_PROPERTIES, name)) {
      throw new RangeError("Unsupported physical material map: " + name);
    }
    if (!value?.isTexture) {
      throw new TypeError("Physical material map '" + name + "' must be a Three.js Texture.");
    }
    output[name] = value;
  }
  return output;
}

function validateMicroDetail(options, maps) {
  if (options === undefined || options === null) {
    if (maps.microColor || maps.microRoughness) {
      throw new TypeError("Microdetail maps require microDetail settings.");
    }
    return null;
  }
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("microDetail must be an object.");
  }
  const uvScale = options.uvScale ?? 8;
  const colorStrength = options.colorStrength ?? 0.2;
  const roughnessStrength = options.roughnessStrength ?? 0.35;
  if (!Number.isFinite(uvScale) || uvScale <= 0 || uvScale > 256) {
    throw new RangeError("Microdetail uvScale must be in (0, 256].");
  }
  for (const [name, value] of [["colorStrength", colorStrength], ["roughnessStrength", roughnessStrength]]) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError("Microdetail " + name + " must be in [0, 1].");
    }
  }
  return Object.freeze({ uvScale, colorStrength, roughnessStrength });
}

function assignMaterialMaps(material, maps) {
  for (const [name, property] of Object.entries(MAP_PROPERTIES)) {
    if (maps[name]) material[property] = maps[name];
  }
}

function applyParallaxTextureNodes(material, config, maps, parallax, microDetail) {
  const parallaxUV = createParallaxOcclusionUV(maps.height, uv(), parallax);
  const detailUV = microDetail ? parallaxUV.mul(float(microDetail.uvScale)) : parallaxUV;

  if (maps.albedo) {
    let sampledAlbedo = texture(maps.albedo, parallaxUV).rgb;
    if (maps.microColor && microDetail.colorStrength > 0) {
      const detailSignal = texture(maps.microColor, detailUV).rgb.mul(2);
      const modulation = mix(
        vec3(1),
        detailSignal,
        float(microDetail.colorStrength)
      );
      sampledAlbedo = sampledAlbedo.mul(modulation);
    }
    material.colorNode = sampledAlbedo.mul(color(new Color(...config.color)));
  }

  if (maps.normal) {
    material.normalNode = normalMap(texture(maps.normal, parallaxUV).rgb, vec2(1, 1));
  }

  if (maps.roughness) {
    let sampledRoughness = texture(maps.roughness, parallaxUV).g;
    if (maps.microRoughness && microDetail.roughnessStrength > 0) {
      const detailRoughness = mix(
        float(1),
        texture(maps.microRoughness, detailUV).g,
        float(microDetail.roughnessStrength)
      );
      sampledRoughness = sampledRoughness.mul(detailRoughness);
    }
    material.roughnessNode = sampledRoughness.mul(float(config.roughness));
  }

  if (maps.metalness) {
    material.metalnessNode = texture(maps.metalness, parallaxUV).b.mul(float(config.metalness));
  }

  if (maps.clearcoat) {
    material.clearcoatNode = texture(maps.clearcoat, parallaxUV).r.mul(float(config.clearcoat));
  }
  if (maps.clearcoatRoughness) {
    material.clearcoatRoughnessNode = texture(maps.clearcoatRoughness, parallaxUV).g
      .mul(float(config.clearcoatRoughness));
  }
  if (maps.clearcoatNormal) {
    material.clearcoatNormalNode = normalMap(texture(maps.clearcoatNormal, parallaxUV).rgb, vec2(1, 1));
  }
  if (maps.sheenColor) {
    material.sheenNode = texture(maps.sheenColor, parallaxUV).rgb
      .mul(color(new Color(...config.sheenColor)))
      .mul(float(config.sheen));
  }
  if (maps.sheenRoughness) {
    material.sheenRoughnessNode = texture(maps.sheenRoughness, parallaxUV).a
      .mul(float(config.sheenRoughness));
  }
  if (maps.iridescence) {
    material.iridescenceNode = texture(maps.iridescence, parallaxUV).r
      .mul(float(config.iridescence));
  }
  if (maps.iridescenceThickness) {
    const thicknessWeight = texture(maps.iridescenceThickness, parallaxUV).g;
    material.iridescenceThicknessNode = mix(
      float(config.iridescenceThicknessMinimum),
      float(config.iridescenceThicknessMaximum),
      thicknessWeight
    );
  }
  if (maps.transmission) {
    material.transmissionNode = texture(maps.transmission, parallaxUV).r
      .mul(float(config.transmission));
  }
  if (maps.thickness) {
    material.thicknessNode = texture(maps.thickness, parallaxUV).g.mul(float(config.thickness));
  }

  const originalLightingModel = material.setupLightingModel;
  material.setupLightingModel = function (builder) {
    const model = originalLightingModel.call(this, builder);
    const baseDirect = model.direct.bind(model);
    model.direct = (input, currentBuilder) => {
      const visibility = createParallaxOcclusionVisibility(
        maps.height,
        parallaxUV,
        input.lightDirection,
        parallax
      );
      return baseDirect({
        ...input,
        lightColor: input.lightColor.mul(visibility)
      }, currentBuilder);
    };
    if (typeof model.directRectArea === "function") {
      const baseDirectRectArea = model.directRectArea.bind(model);
      model.directRectArea = (input, currentBuilder) => {
        const lightDirection = input.lightPosition.sub(positionView).normalize();
        const visibility = createParallaxOcclusionVisibility(
          maps.height,
          parallaxUV,
          lightDirection,
          parallax
        );
        return baseDirectRectArea({
          ...input,
          lightColor: input.lightColor.mul(visibility)
        }, currentBuilder);
      };
    }
    return model;
  };
  const originalCacheKey = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () =>
    originalCacheKey() + ":gge-pom-self-shadow:" +
    [parallax.heightScale ?? 0.04, parallax.shadowLayers ?? 16,
      parallax.shadowBias ?? 0.002, parallax.shadowStrength ?? 1].join(":");
  material.userData.ggeParallaxOcclusion = Object.freeze({
    mode: "view-dependent-uv-ray-march",
    maxLayers: parallax.maxLayers ?? 32,
    minLayers: parallax.minLayers ?? 8,
    heightScale: parallax.heightScale ?? 0.04,
    shadowLayers: parallax.shadowLayers ?? 16,
    shadowBias: parallax.shadowBias ?? 0.002,
    shadowStrength: parallax.shadowStrength ?? 1,
    sharedUVForMaps: true,
    heightfieldSelfShadow: true,
    areaLightShadowApproximation: "center-direction",
    geometricSilhouette: false,
    meshShadowMapsRemainEnabled: true
  });
}

export function createLayeredPhysicalMaterial(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Layered physical material options must be an object.");
  }
  const config = createPhysicalMaterialConfig(options);
  const maps = validateTextureMaps(options.maps);
  const microDetail = validateMicroDetail(options.microDetail, maps);
  const parallax = options.parallax ?? null;
  if (parallax !== null) {
    if (!parallax || typeof parallax !== "object" || Array.isArray(parallax)) {
      throw new TypeError("Parallax settings must be an object or null.");
    }
    if (!maps.height) throw new TypeError("POM requires maps.height.");
    if (!["albedo", "normal", "roughness", "metalness"].some((name) => maps[name])) {
      throw new TypeError("POM requires at least one aligned albedo, normal, roughness or metalness map.");
    }
  }
  if (maps.height && parallax === null) {
    throw new TypeError("A height map is only accepted when parallax settings are enabled.");
  }

  const MaterialType = config.sss ? MeshSSSNodeMaterial : MeshPhysicalNodeMaterial;
  const material = new MaterialType({
    color: new Color(...config.color),
    metalness: config.metalness,
    roughness: config.roughness,
    ior: config.ior,
    specularIntensity: config.specularIntensity,
    clearcoat: config.clearcoat,
    clearcoatRoughness: config.clearcoatRoughness,
    sheen: config.sheen,
    sheenColor: new Color(...config.sheenColor),
    sheenRoughness: config.sheenRoughness,
    anisotropy: config.anisotropy,
    anisotropyRotation: config.anisotropyRotation,
    iridescence: config.iridescence,
    iridescenceIOR: config.iridescenceIOR,
    iridescenceThicknessMinimum: config.iridescenceThicknessMinimum,
    iridescenceThicknessMaximum: config.iridescenceThicknessMaximum,
    transmission: config.transmission,
    thickness: config.thickness,
    attenuationColor: new Color(...config.attenuationColor),
    attenuationDistance: config.attenuationDistance,
    dispersion: config.dispersion
  });

  assignMaterialMaps(material, maps);
  if (parallax !== null) {
    applyParallaxTextureNodes(material, config, maps, parallax, microDetail);
  }

  if (config.sss) {
    material.thicknessColorNode = color(new Color(...config.sss.color));
    material.thicknessDistortionNode = float(config.sss.distortion);
    material.thicknessAmbientNode = float(config.sss.ambient);
    material.thicknessAttenuationNode = float(config.sss.attenuation);
    material.thicknessPowerNode = float(config.sss.power);
    material.thicknessScaleNode = float(config.sss.scale);
    material.userData.ggeSSSMode = "raster-preview-direct-translucency-with-path-traced-random-walk-bssrdf";
  }

  material.userData.ggePathTracingMaterial = Object.freeze({
    albedo: Object.freeze([...config.color]),
    emission: Object.freeze([0, 0, 0]),
    roughness: config.roughness,
    metalness: config.metalness,
    ior: config.ior,
    anisotropy: config.sss?.anisotropy ?? 0,
    sigmaA: config.sss?.sigmaA ?? Object.freeze([0, 0, 0]),
    sigmaS: config.sss?.sigmaS ?? Object.freeze([0, 0, 0]),
    subsurface: Boolean(config.sss),
    thickness: config.sss?.thickness ?? Math.max(config.thickness, 0)
  });
  material.userData.ggePhysicalMaterial = Object.freeze({
    model: "three-r187-energy-aware-physical-node-material",
    layeredLobes: Object.freeze({
      base: true,
      clearcoat: config.clearcoat > 0,
      sheen: config.sheen > 0,
      anisotropy: config.anisotropy > 0,
      iridescence: config.iridescence > 0,
      transmission: config.transmission > 0,
      subsurfaceApproximation: Boolean(config.sss)
    }),
    maps: Object.freeze(Object.keys(maps)),
    microDetail: Boolean(microDetail)
  });
  return material;
}
