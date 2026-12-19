import {
  Color,
  IcosahedronGeometry,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  SphereGeometry,
  TorusKnotGeometry
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createWebGLLighting } from "./createWebGLLighting.js";
import { createWebGLPhysicalMaterial } from "./WebGLPhysicalMaterial.js";
import { configureWebGLBloomSource } from "./WebGLSelectiveBloomPass.js";
import { evaluateSnowACEScg, evaluateIceACEScg, evaluateIceRefractiveIndex } from "../Environment/CryosphereOptics.js";
import { createSnowCrystalGeometry, createIceCrystalGeometry } from "../Materials/SnowCrystalGeometry.js";

function validateOptions(options) {
  const {
    environmentIntensity = 1.15,
    roomEnvironmentSize = 512,
    sunIntensity = 3.6,
    shadowResolution = 4096,
    shadowExtent = 24,
    cascades = 4,
    shadowFar = 320,
    cascadeFade = true
  } = options;
  if (!Number.isFinite(environmentIntensity) || environmentIntensity < 0 || environmentIntensity > 16) {
    throw new RangeError("WebGL environment intensity must be in [0, 16].");
  }
  if (!Number.isInteger(roomEnvironmentSize) || roomEnvironmentSize < 64 ||
      roomEnvironmentSize > 2048 || (roomEnvironmentSize & (roomEnvironmentSize - 1)) !== 0) {
    throw new RangeError("WebGL PMREM size must be a power of two in [64, 2048].");
  }
  if (!Number.isFinite(sunIntensity) || sunIntensity < 0 || sunIntensity > 100) {
    throw new RangeError("WebGL sun intensity must be in [0, 100].");
  }
  if (!Number.isInteger(shadowResolution) || shadowResolution < 256 ||
      (shadowResolution & (shadowResolution - 1)) !== 0) {
    throw new RangeError("WebGL shadow resolution must be a power of two of at least 256.");
  }
  if (!Number.isFinite(shadowExtent) || shadowExtent <= 0 ||
      !Number.isFinite(shadowFar) || shadowFar <= 0) {
    throw new RangeError("WebGL shadow extent and distance must be positive.");
  }
  if (!Number.isInteger(cascades) || cascades < 2 || cascades > 8) {
    throw new RangeError("WebGL CSM cascade count must be in [2, 8].");
  }
  if (typeof cascadeFade !== "boolean") throw new TypeError("WebGL cascadeFade must be boolean.");
  return {
    environmentIntensity,
    roomEnvironmentSize,
    sunIntensity,
    shadowResolution,
    shadowExtent,
    cascades,
    shadowFar,
    cascadeFade
  };
}

function disposeSceneResources(scene) {
  const geometries = new Set();
  const materials = new Set();
  scene.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    if (Array.isArray(object.material)) object.material.forEach(material => materials.add(material));
    else if (object.material) materials.add(object.material);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

/**
 * WebGL-native version of GGE's physical showcase.
 *
 * It uses Three.js MeshPhysicalMaterial/GLSL, WebGL PMREM and the WebGL CSM
 * addon. It deliberately does not construct WebGPU NodeMaterials, TSL nodes,
 * CSMShadowNodes or WGSL resources.
 */
export function createWebGLShowcaseScene(renderer, skyBackgroundTexture = null, options = {}) {
  if (!renderer?.isWebGLRenderer) {
    throw new TypeError("Create the WebGL showcase only with an initialized WebGLRenderer.");
  }
  const quality = validateOptions(options);
  const pmremGenerator = new PMREMGenerator(renderer);
  let roomEnvironment = null;
  let environmentTarget = null;
  try {
    pmremGenerator.compileEquirectangularShader();
    if (skyBackgroundTexture) {
      environmentTarget = pmremGenerator.fromEquirectangular(skyBackgroundTexture);
    } else {
      roomEnvironment = new RoomEnvironment();
      environmentTarget = pmremGenerator.fromScene(
        roomEnvironment, 0.04, 0.1, 100,
        { size: quality.roomEnvironmentSize }
      );
    }
  } finally {
    pmremGenerator.dispose();
  }

  const scene = new Scene();
  scene.background = skyBackgroundTexture || new Color("#080b11");
  scene.environment = environmentTarget.texture;
  scene.environmentIntensity = quality.environmentIntensity;
  scene.userData.ggeLighting = Object.freeze({
    backend: "webgl2",
    model: "native GLSL metallic-roughness physical material",
    environment: "linear-radiance PMREM-prefiltered specular and diffuse IBL",
    environmentEnergy: "single scene-level multiplier; material envMapIntensity = 1",
    shadows: "WebGL CSM addon with practical cascades and overlap fading"
  });

  const camera = new PerspectiveCamera(48, 1, 0.05, 500);
  camera.position.set(8.4, 5.8, 10.8);
  camera.lookAt(0, 1, 0);
  const lighting = createWebGLLighting(scene, {
    camera,
    intensity: quality.sunIntensity,
    shadowResolution: quality.shadowResolution,
    shadowExtent: quality.shadowExtent,
    cascades: quality.cascades,
    shadowFar: quality.shadowFar,
    cascadeFade: quality.cascadeFade
  });

  const floor = new Mesh(
    new PlaneGeometry(200, 200),
    new MeshStandardMaterial({
      color: new Color("#111722"),
      roughness: 0.82,
      metalness: 0.02
    })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.9;
  floor.receiveShadow = true;
  scene.add(floor);

  const heroMaterial = createWebGLPhysicalMaterial({
    color: new Color("#93aee8").toArray(),
    metalness: 0.72,
    roughness: 0.2,
    clearcoat: 0.8,
    clearcoatRoughness: 0.12
  });
  heroMaterial.emissive.set("#102c55");
  heroMaterial.emissiveIntensity = 1.1;
  const animatedObject = new Mesh(
    new TorusKnotGeometry(1.12, 0.34, 320, 40, 2, 3),
    heroMaterial
  );
  animatedObject.name = "GGE WebGL Showcase Knot";
  animatedObject.position.set(0, 1.15, 0);
  animatedObject.castShadow = true;
  animatedObject.receiveShadow = true;
  scene.add(animatedObject);

  const left = new Mesh(
    new SphereGeometry(0.82, 72, 56),
    createWebGLPhysicalMaterial({
      color: new Color("#c18b68").toArray(),
      metalness: 0.25,
      roughness: 0.34
    })
  );
  left.position.set(-3, 0, -0.5);
  left.castShadow = true;
  left.receiveShadow = true;
  scene.add(left);

  const right = new Mesh(
    new IcosahedronGeometry(0.92, 5),
    createWebGLPhysicalMaterial({
      color: new Color("#789b9c").toArray(),
      metalness: 0.42,
      roughness: 0.28,
      transmission: 0.08,
      thickness: 0.7
    })
  );
  right.position.set(3.1, 0.12, -0.35);
  right.castShadow = true;
  right.receiveShadow = true;
  scene.add(right);

  const snowOptions = {
    grainRadiusMm: 0.22,
    impurityPpm: 0.15,
    asymmetry: 0.84,
    thicknessMeters: 0.12
  };
  const snowColor = evaluateSnowACEScg(snowOptions).map(value => Math.max(0, Math.min(1, value)));
  const snowMaterial = createWebGLPhysicalMaterial({
    color: snowColor,
    roughness: 0.88,
    sheen: 0.12,
    sheenColor: [0.78, 0.88, 1],
    sheenRoughness: 0.82,
    clearcoat: 0.04,
    clearcoatRoughness: 0.32,
    sss: {
      color: [0.72, 0.86, 1],
      scale: 5,
      attenuation: 0.08,
      sigmaA: [0.28, 0.09, 0.025],
      sigmaS: [1, 0.93, 0.84],
      anisotropy: 0.84,
      thickness: snowOptions.thicknessMeters
    }
  });
  const snowField = new Mesh(
    new SphereGeometry(1, 96, 64),
    snowMaterial
  );
  snowField.name = "WebGL Spectral Snow Accumulation";
  snowField.position.set(-4.15, -0.47, -2.5);
  snowField.scale.set(2.25, 0.48, 1.7);
  snowField.castShadow = true;
  snowField.receiveShadow = true;
  scene.add(snowField);

  const snowCrystal = new Mesh(
    createSnowCrystalGeometry({ radius: 0.82, thickness: 0.045, branchLength: 0.2 }),
    createWebGLPhysicalMaterial({
      color: snowColor,
      roughness: 0.72,
      sheen: 0.12,
      sheenColor: [0.78, 0.88, 1],
      sheenRoughness: 0.82
    })
  );
  snowCrystal.name = "WebGL Sixfold Dendritic Snow Crystal";
  snowCrystal.position.set(-4.05, 0.045, -2.35);
  snowCrystal.rotation.x = -Math.PI / 2;
  snowCrystal.rotation.z = 0.18;
  snowCrystal.castShadow = true;
  scene.add(snowCrystal);

  const iceThickness = 0.36;
  const iceColor = evaluateIceACEScg(iceThickness).map(value => Math.max(0, Math.min(1, value)));
  const icePrism = new Mesh(
    createIceCrystalGeometry({ radius: 0.34, height: 2.05, topScale: 0.78 }),
    createWebGLPhysicalMaterial({
      color: iceColor,
      roughness: 0.065,
      ior: evaluateIceRefractiveIndex(550),
      clearcoat: 0.96,
      clearcoatRoughness: 0.045,
      transmission: 0.96,
      thickness: iceThickness,
      attenuationColor: iceColor,
      attenuationDistance: Math.max(iceThickness, 0.01),
      dispersion: 0.045
    })
  );
  icePrism.name = "WebGL Dispersive Hexagonal Ice Crystal";
  icePrism.position.set(4.1, 0.12, -2.6);
  icePrism.rotation.z = 0.08;
  icePrism.castShadow = true;
  icePrism.receiveShadow = true;
  scene.add(icePrism);

  const iceShardThickness = 0.12;
  const iceShard = new Mesh(
    createIceCrystalGeometry({ radius: 0.19, height: 1.15, topScale: 0.48 }),
    createWebGLPhysicalMaterial({
      color: evaluateIceACEScg(iceShardThickness).map(value => Math.max(0, Math.min(1, value))),
      roughness: 0.035,
      ior: evaluateIceRefractiveIndex(550),
      clearcoat: 1,
      transmission: 0.96,
      thickness: iceShardThickness,
      attenuationDistance: iceShardThickness,
      dispersion: 0.055
    })
  );
  iceShard.name = "WebGL Secondary Ice Facet";
  iceShard.position.set(4.62, -0.22, -2.15);
  iceShard.rotation.z = -0.42;
  iceShard.castShadow = true;
  scene.add(iceShard);

  // Register every opaque/physical material with the WebGL CSM shader path.
  scene.traverse(object => {
    const materials = Array.isArray(object.material)
      ? object.material
      : object.material ? [object.material] : [];
    for (const material of materials) lighting.csm.setupMaterial(material);
  });
  // Preserve the material-specific bloom contribution from the WebGPU
  // showcase while using a dedicated WebGL GLSL output-mask uniform.
  configureWebGLBloomSource(animatedObject, 0.85);
  lighting.update();

  const controlsFactory = element => {
    const controls = new OrbitControls(camera, element);
    controls.target.set(0, 0.7, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 3.2;
    controls.maxDistance = 32;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.update();
    return controls;
  };

  function refreshEnvironment() {
    if (!skyBackgroundTexture) return false;
    const generator = new PMREMGenerator(renderer);
    let replacement;
    try {
      generator.compileEquirectangularShader();
      replacement = generator.fromEquirectangular(skyBackgroundTexture);
    } catch (error) {
      replacement?.dispose();
      throw error;
    } finally {
      generator.dispose();
    }
    const previous = environmentTarget;
    environmentTarget = replacement;
    scene.environment = replacement.texture;
    previous?.dispose();
    return true;
  }

  return {
    scene,
    camera,
    animatedObject,
    lighting,
    controlsFactory,
    refreshEnvironment,
    update() {
      lighting.update();
    },
    dispose() {
      scene.environment = null;
      lighting.dispose();
      environmentTarget?.dispose();
      disposeSceneResources(scene);
      if (roomEnvironment) {
        disposeSceneResources(roomEnvironment);
        roomEnvironment.clear();
      }
      scene.clear();
    }
  };
}
