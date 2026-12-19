import { ShaderChunk } from "three";

const MATERIAL_MAPS = Object.freeze([
  ["USE_MAP", "vMapUv", "mapTransform"],
  ["USE_NORMALMAP", "vNormalMapUv", "normalMapTransform"],
  ["USE_ROUGHNESSMAP", "vRoughnessMapUv", "roughnessMapTransform"],
  ["USE_METALNESSMAP", "vMetalnessMapUv", "metalnessMapTransform"],
  ["USE_AOMAP", "vAoMapUv", "aoMapTransform"],
  ["USE_CLEARCOATMAP", "vClearcoatMapUv", "clearcoatMapTransform"],
  ["USE_CLEARCOAT_ROUGHNESSMAP", "vClearcoatRoughnessMapUv", "clearcoatRoughnessMapTransform"],
  ["USE_CLEARCOAT_NORMALMAP", "vClearcoatNormalMapUv", "clearcoatNormalMapTransform"],
  ["USE_SHEEN_COLORMAP", "vSheenColorMapUv", "sheenColorMapTransform"],
  ["USE_SHEEN_ROUGHNESSMAP", "vSheenRoughnessMapUv", "sheenRoughnessMapTransform"],
  ["USE_ANISOTROPYMAP", "vAnisotropyMapUv", "anisotropyMapTransform"],
  ["USE_IRIDESCENCEMAP", "vIridescenceMapUv", "iridescenceMapTransform"],
  ["USE_IRIDESCENCE_THICKNESSMAP", "vIridescenceThicknessMapUv", "iridescenceThicknessMapTransform"],
  ["USE_TRANSMISSIONMAP", "vTransmissionMapUv", "transmissionMapTransform"],
  ["USE_THICKNESSMAP", "vThicknessMapUv", "thicknessMapTransform"]
]);

const POM_GLSL = `
uniform sampler2D ggeHeightMap;
uniform mat3 ggeHeightMapTransform;
uniform int ggePOMMinLayers;
uniform int ggePOMMaxLayers;
uniform float ggePOMHeightScale;
uniform int ggePOMShadowLayers;
uniform float ggePOMShadowBias;
uniform float ggePOMShadowStrength;
uniform sampler2D ggeMicroColorMap;
uniform sampler2D ggeMicroRoughnessMap;
uniform mat3 ggeMicroColorTransform;
uniform mat3 ggeMicroRoughnessTransform;
uniform float ggeMicroUVScale;
uniform float ggeMicroColorStrength;
uniform float ggeMicroRoughnessStrength;

mat3 ggePOMTangentFrame() {
#ifdef FLAT_SHADED
  vec3 normal = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
#else
  vec3 normal = normalize(vNormal);
#endif
#ifdef DOUBLE_SIDED
  if (!gl_FrontFacing) normal = -normal;
#endif
  vec3 position = -vViewPosition;
  vec3 dp1 = dFdx(position);
  vec3 dp2 = dFdy(position);
  vec2 duv1 = dFdx(vUv);
  vec2 duv2 = dFdy(vUv);
  vec3 dp2perp = cross(dp2, normal);
  vec3 dp1perp = cross(normal, dp1);
  vec3 tangent = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 bitangent = dp2perp * duv1.y + dp1perp * duv2.y;
  float inverseScale = inversesqrt(max(
    max(dot(tangent, tangent), dot(bitangent, bitangent)),
    1e-20
  ));
  return mat3(tangent * inverseScale, bitangent * inverseScale, normal);
}

float ggePOMSampleHeight(vec2 uv) {
  vec2 heightUv = (ggeHeightMapTransform * vec3(uv, 1.0)).xy;
  return texture2D(ggeHeightMap, heightUv).r;
}

vec2 ggeParallaxOcclusionUV(vec2 baseUV, mat3 tangentFrame, vec3 viewDirection) {
  if (ggePOMHeightScale <= 0.0) return baseUV;
  vec3 tangentView = transpose(tangentFrame) * normalize(viewDirection);
  float absViewZ = abs(tangentView.z);
  float safeViewZ = sign(tangentView.z) * max(absViewZ, 0.05);
  float layerCount = mix(
    float(ggePOMMaxLayers),
    float(ggePOMMinLayers),
    clamp(absViewZ, 0.0, 1.0)
  );
  float layerDepthStep = 1.0 / layerCount;
  vec2 uvStep = tangentView.xy / safeViewZ *
    (ggePOMHeightScale / layerCount);
  vec2 currentUV = baseUV;
  float currentLayerDepth = 0.0;
  float sampledHeight = ggePOMSampleHeight(currentUV);

  for (int index = 0; index < 64; index++) {
    if (index >= ggePOMMaxLayers || float(index) >= layerCount) break;
    float surfaceDepth = 1.0 - sampledHeight;
    if (currentLayerDepth > surfaceDepth) break;
    currentUV -= uvStep;
    currentLayerDepth += layerDepthStep;
    sampledHeight = ggePOMSampleHeight(currentUV);
  }

  vec2 previousUV = currentUV + uvStep;
  float afterSurfaceDepth = 1.0 - sampledHeight;
  float beforeSurfaceDepth = 1.0 - ggePOMSampleHeight(previousUV);
  float afterDepth = afterSurfaceDepth - currentLayerDepth;
  float beforeDepth = beforeSurfaceDepth - (currentLayerDepth - layerDepthStep);
  float depthDifference = afterDepth - beforeDepth;
  float safeDenominator = sign(depthDifference) * max(abs(depthDifference), 1e-5);
  float interpolation = clamp(afterDepth / safeDenominator, 0.0, 1.0);
  return mix(currentUV, previousUV, interpolation);
}

float ggePOMSelfVisibility(vec2 surfaceUV, mat3 tangentFrame, vec3 lightDirectionView) {
  if (ggePOMHeightScale <= 0.0 || ggePOMShadowStrength <= 0.0) return 1.0;
  vec3 tangentLight = transpose(tangentFrame) * normalize(lightDirectionView);
  float lightZ = tangentLight.z;
  float safeLightZ = max(lightZ, 0.05);
  vec2 uvStep = tangentLight.xy / safeLightZ *
    (ggePOMHeightScale / float(ggePOMShadowLayers));
  float startDepth = 1.0 - ggePOMSampleHeight(surfaceUV);
  vec2 currentUV = surfaceUV;
  float visibility = 1.0;
  for (int index = 0; index < 64; index++) {
    if (index >= ggePOMShadowLayers) break;
    currentUV += uvStep;
    float rayDepth = startDepth -
      (float(index) + 1.0) / float(ggePOMShadowLayers);
    float sampledDepth = 1.0 - ggePOMSampleHeight(currentUV);
    if (sampledDepth < rayDepth - ggePOMShadowBias) {
      visibility = 1.0 - ggePOMShadowStrength;
      break;
    }
  }
  if (lightZ <= 0.0) visibility = 0.0;
  return visibility;
}
`;

const POM_MAP_COORDINATE_GLSL = MATERIAL_MAPS.map(([define, varying, transform]) => `
#ifdef ${define}
vec2 ggeShifted_${varying} = ${varying} + (${transform} * vec3(ggePOMOffset, 0.0)).xy;
#define ${varying} ggeShifted_${varying}
#endif
`).join("\n");

const BLOOM_AND_MICRODETAIL_GLSL = `
#ifdef USE_MAP
  if (ggeMicroColorStrength > 0.0) {
    vec2 ggeMicroUV = (ggeMicroColorTransform *
      vec3(ggePOMUV * ggeMicroUVScale, 1.0)).xy;
    vec3 ggeMicroSignal = texture2D(ggeMicroColorMap, ggeMicroUV).rgb * 2.0;
    diffuseColor.rgb *= mix(vec3(1.0), ggeMicroSignal, ggeMicroColorStrength);
  }
#endif
`;

function validatePOMOptions(heightMap, options = {}) {
  if (!heightMap?.isTexture) throw new TypeError("WebGL POM requires a valid height texture.");
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("WebGL POM options must be an object.");
  }
  const config = {
    heightScale: options.heightScale ?? 0.04,
    minLayers: options.minLayers ?? 8,
    maxLayers: options.maxLayers ?? 32,
    shadowLayers: options.shadowLayers ?? 16,
    shadowBias: options.shadowBias ?? 0.002,
    shadowStrength: options.shadowStrength ?? 1
  };
  if (!Number.isFinite(config.heightScale) || config.heightScale < 0 || config.heightScale > 0.2) {
    throw new RangeError("WebGL POM heightScale must be in [0, 0.2].");
  }
  if (!Number.isSafeInteger(config.minLayers) || !Number.isSafeInteger(config.maxLayers) ||
      config.minLayers < 2 || config.maxLayers < config.minLayers || config.maxLayers > 64) {
    throw new RangeError("WebGL POM layer range must satisfy 2 <= minLayers <= maxLayers <= 64.");
  }
  if (!Number.isSafeInteger(config.shadowLayers) || config.shadowLayers < 2 || config.shadowLayers > 64) {
    throw new RangeError("WebGL POM shadowLayers must be in [2, 64].");
  }
  if (!Number.isFinite(config.shadowBias) || config.shadowBias < 0 || config.shadowBias > 0.1) {
    throw new RangeError("WebGL POM shadowBias must be in [0, 0.1].");
  }
  if (!Number.isFinite(config.shadowStrength) || config.shadowStrength < 0 || config.shadowStrength > 1) {
    throw new RangeError("WebGL POM shadowStrength must be in [0, 1].");
  }
  return Object.freeze(config);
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
  const config = {
    uvScale: options.uvScale ?? 8,
    colorStrength: options.colorStrength ?? 0.2,
    roughnessStrength: options.roughnessStrength ?? 0.35
  };
  if (!Number.isFinite(config.uvScale) || config.uvScale <= 0 || config.uvScale > 256) {
    throw new RangeError("WebGL microdetail uvScale must be in (0, 256].");
  }
  for (const [name, value] of [["colorStrength", config.colorStrength], ["roughnessStrength", config.roughnessStrength]]) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError("WebGL microdetail " + name + " must be in [0, 1].");
    }
  }
  if (config.colorStrength > 0 && !maps.microColor) {
    throw new TypeError("WebGL microdetail colorStrength requires maps.microColor.");
  }
  if (config.roughnessStrength > 0 && !maps.microRoughness) {
    throw new TypeError("WebGL microdetail roughnessStrength requires maps.microRoughness.");
  }
  return Object.freeze(config);
}

function updateTextureMatrix(texture) {
  if (texture.matrixAutoUpdate) texture.updateMatrix();
  return texture.matrix;
}

function injectUVOffset(shaderSource) {
  const declarationsMarker = "#include <normal_pars_fragment>";
  const mainMarker = "#include <clipping_planes_fragment>";
  if (!shaderSource.includes(declarationsMarker) || !shaderSource.includes(mainMarker)) {
    throw new Error("WebGL POM could not locate MeshPhysicalMaterial shader insertion points.");
  }
  const declarations = MATERIAL_MAPS.map(([define, varying, transform]) => `
#ifdef ${define}
vec2 ggeShifted_${varying} = ${varying} + (${transform} * vec3(ggePOMOffset, 0.0)).xy;
#define ${varying} ggeShifted_${varying}
#endif
`).join("\n");
  const withFunctions = shaderSource.replace(
    declarationsMarker,
    declarationsMarker + "\n" + POM_GLSL
  );
  const mainInjection = `
mat3 ggePOMFrame = ggePOMTangentFrame();
vec2 ggePOMUV = ggeParallaxOcclusionUV(vUv, ggePOMFrame, normalize(vViewPosition));
vec2 ggePOMOffset = ggePOMUV - vUv;
${declarations}
`;
  return withFunctions.replace(mainMarker, mainMarker + "\n" + mainInjection);
}

function injectMicroDetail(shaderSource, options) {
  if (options.colorStrength > 0) {
    const marker = "#include <map_fragment>";
    if (!shaderSource.includes(marker)) {
      throw new Error("WebGL microdetail could not locate map_fragment.");
    }
    const code = `
vec2 ggeMicroColorUv = (ggeMicroColorTransform *
  vec3(ggePOMUV * ggeMicroUVScale, 1.0)).xy;
vec3 ggeMicroColorSignal = texture2D(ggeMicroColorMap, ggeMicroColorUv).rgb * 2.0;
diffuseColor.rgb *= mix(vec3(1.0), ggeMicroColorSignal, ggeMicroColorStrength);
`;
    shaderSource = shaderSource.replace(marker, marker + "\n" + code);
  }
  if (options.roughnessStrength > 0) {
    const marker = "#include <roughnessmap_fragment>";
    if (!shaderSource.includes(marker)) {
      throw new Error("WebGL microdetail could not locate roughnessmap_fragment.");
    }
    const code = `
vec2 ggeMicroRoughnessUv = (ggeMicroRoughnessTransform *
  vec3(ggePOMUV * ggeMicroUVScale, 1.0)).xy;
float ggeMicroRoughnessSignal = texture2D(ggeMicroRoughnessMap, ggeMicroRoughnessUv).g;
roughnessFactor *= mix(1.0, ggeMicroRoughnessSignal, ggeMicroRoughnessStrength);
`;
    shaderSource = shaderSource.replace(marker, marker + "\n" + code);
  }
  return shaderSource;
}

function injectSelfShadow(shaderSource) {
  const markers = [
    [/getPointLightInfo\(\s*pointLight\s*,\s*geometryPosition\s*,\s*directLight\s*\);/g,
      "directLight.color *= ggePOMSelfVisibility(ggePOMUV, ggePOMFrame, directLight.direction);"],
    [/getSpotLightInfo\(\s*spotLight\s*,\s*geometryPosition\s*,\s*directLight\s*\);/g,
      "directLight.color *= ggePOMSelfVisibility(ggePOMUV, ggePOMFrame, directLight.direction);"],
    [/getSunLightInfo\(\s*sunLight\s*,\s*directLight\s*\);/g,
      "directLight.color *= ggePOMSelfVisibility(ggePOMUV, ggePOMFrame, directLight.direction);"],
    [/getDirectionalLightInfo\(\s*directionalLight\s*,\s*directLight\s*\);/g,
      "directLight.color *= ggePOMSelfVisibility(ggePOMUV, ggePOMFrame, directLight.direction);"],
    [/rectAreaLight = rectAreaLights\[ i \];/g,
      "rectAreaLight = rectAreaLights[ i ];\n\t\tvec3 ggeRectLightDirection = normalize(rectAreaLight.position - geometryPosition);\n\t\trectAreaLight.color *= ggePOMSelfVisibility(ggePOMUV, ggePOMFrame, ggeRectLightDirection);"]
  ];
  let chunk = ShaderChunk.lights_fragment_begin;
  if (typeof chunk !== "string") {
    throw new Error("WebGL POM could not access Three.js light shader chunk.");
  }
  for (const [pattern, replacement] of markers) {
    chunk = chunk.replace(pattern, match => match + "\n\t\t" + replacement);
  }
  const marker = "#include <lights_fragment_begin>";
  if (!shaderSource.includes(marker)) {
    throw new Error("WebGL POM could not locate lights_fragment_begin.");
  }
  return shaderSource.replace(marker, chunk);
}

/**
 * Installs a native WebGL GLSL POM path on MeshPhysicalMaterial.
 * It uses the active Three.js light chunk at compile time so WebGL CSM setup
 * remains intact and receives the same height-field self-shadow treatment.
 */
export function installWebGLParallaxOcclusion(material, {
  heightMap,
  options = {},
  microDetail = null,
  microColorMap = null,
  microRoughnessMap = null
} = {}) {
  if (!material?.isMeshPhysicalMaterial) {
    throw new TypeError("WebGL POM requires a MeshPhysicalMaterial.");
  }
  const pom = validatePOMOptions(heightMap, options);
  const maps = { microColor: microColorMap, microRoughness: microRoughnessMap };
  const micro = microDetail ? validateMicroDetail(microDetail, maps) : null;
  const mapTexture = (texture, label) => {
    if (texture !== null && texture !== undefined && !texture?.isTexture) {
      throw new TypeError("WebGL POM " + label + " must be a Three.js Texture.");
    }
    return texture || null;
  };
  microColorMap = mapTexture(microColorMap, "microColorMap");
  microRoughnessMap = mapTexture(microRoughnessMap, "microRoughnessMap");
  if (micro?.colorStrength > 0 && !microColorMap) {
    throw new TypeError("WebGL microdetail colorStrength requires a microColor texture.");
  }
  if (micro?.roughnessStrength > 0 && !microRoughnessMap) {
    throw new TypeError("WebGL microdetail roughnessStrength requires a microRoughness texture.");
  }

  updateTextureMatrix(heightMap);
  if (microColorMap) updateTextureMatrix(microColorMap);
  if (microRoughnessMap) updateTextureMatrix(microRoughnessMap);

  const uniforms = {
    ggeHeightMap: { value: heightMap },
    ggeHeightMapTransform: { value: heightMap.matrix },
    ggePOMMinLayers: { value: pom.minLayers },
    ggePOMMaxLayers: { value: pom.maxLayers },
    ggePOMHeightScale: { value: pom.heightScale },
    ggePOMShadowLayers: { value: pom.shadowLayers },
    ggePOMShadowBias: { value: pom.shadowBias },
    ggePOMShadowStrength: { value: pom.shadowStrength },
    ggeMicroColorMap: { value: microColorMap },
    ggeMicroRoughnessMap: { value: microRoughnessMap },
    ggeMicroColorTransform: { value: microColorMap ? microColorMap.matrix : heightMap.matrix },
    ggeMicroRoughnessTransform: { value: microRoughnessMap ? microRoughnessMap.matrix : heightMap.matrix },
    ggeMicroUVScale: { value: micro?.uvScale ?? 1 },
    ggeMicroColorStrength: { value: micro?.colorStrength ?? 0 },
    ggeMicroRoughnessStrength: { value: micro?.roughnessStrength ?? 0 }
  };

  const previousCompile = material.onBeforeCompile;
  const previousCacheKey = material.customProgramCacheKey.bind(material);
  material.onBeforeCompile = function (shader, renderer) {
    previousCompile.call(this, shader, renderer);
    shader.fragmentShader = injectUVOffset(shader.fragmentShader);
    if (micro) shader.fragmentShader = injectMicroDetail(shader.fragmentShader, micro);
    shader.fragmentShader = injectSelfShadow(shader.fragmentShader);
    for (const [name, uniform] of Object.entries(uniforms)) {
      shader.uniforms[name] = uniform;
    }
  };
  material.customProgramCacheKey = () =>
    previousCacheKey() + ":gge-webgl-pom-v1:" +
    [
      heightMap.uuid,
      pom.heightScale,
      pom.minLayers,
      pom.maxLayers,
      pom.shadowLayers,
      pom.shadowBias,
      pom.shadowStrength,
      micro?.uvScale ?? 1,
      micro?.colorStrength ?? 0,
      micro?.roughnessStrength ?? 0,
      microColorMap?.uuid ?? "none",
      microRoughnessMap?.uuid ?? "none"
    ].join(":");
  material.needsUpdate = true;
  material.userData.ggeParallaxOcclusion = Object.freeze({
    backend: "webgl2",
    mode: "native-glsl-view-dependent-parallax-ray-march",
    maxLayers: pom.maxLayers,
    minLayers: pom.minLayers,
    heightScale: pom.heightScale,
    shadowLayers: pom.shadowLayers,
    shadowBias: pom.shadowBias,
    shadowStrength: pom.shadowStrength,
    sharedUVForMaps: true,
    heightfieldSelfShadow: true,
    areaLightShadowApproximation: "center-direction",
    geometricSilhouette: false,
    meshShadowMapsRemainEnabled: true,
    microDetail: Boolean(micro)
  });

  const state = { wrapper: material.onBeforeCompile };
  const ensure = () => {
    if (material.onBeforeCompile === state.wrapper) return;
    const prior = material.onBeforeCompile;
    const cacheKey = material.customProgramCacheKey.bind(material);
    material.onBeforeCompile = function (shader, renderer) {
      prior.call(this, shader, renderer);
      shader.fragmentShader = injectUVOffset(shader.fragmentShader);
      if (micro) shader.fragmentShader = injectMicroDetail(shader.fragmentShader, micro);
      shader.fragmentShader = injectSelfShadow(shader.fragmentShader);
      for (const [name, uniform] of Object.entries(uniforms)) {
        shader.uniforms[name] = uniform;
      }
    };
    material.customProgramCacheKey = () =>
      cacheKey() + ":gge-webgl-pom-after-other-hooks:" + heightMap.uuid;
    state.wrapper = material.onBeforeCompile;
    material.needsUpdate = true;
  };
  material.userData.ggeEnsureParallaxHook = ensure;
  return material;
}

export function ensureWebGLParallaxOcclusionHook(material) {
  material?.userData?.ggeEnsureParallaxHook?.();
}
