import {
  Color, FogExp2, IcosahedronGeometry, Mesh, MeshPhysicalMaterial, MeshStandardMaterial,
  PerspectiveCamera, PlaneGeometry, PMREMGenerator, Scene, SphereGeometry
} from "three/webgpu";
import { float, mrt } from "three/tsl";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createLighting } from "./Lighting/createLighting.js";
import { createSnowMaterial, createIceMaterial } from "./Materials/CryosphereMaterials.js";
import { createSnowCrystalGeometry, createIceCrystalGeometry } from "./Materials/SnowCrystalGeometry.js";
import { createOpticalCrystalShowcase } from "./createOpticalCrystalShowcase.js";
import { configureIdleAutoOrbit } from "./ShowcaseControls.js";

function disposeSceneResources(scene) {
  const geometries = new Set();
  const materials = new Set();
  scene.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    if (Array.isArray(object.material)) object.material.forEach((material) => materials.add(material));
    else if (object.material) materials.add(object.material);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

function validateShowcaseOptions(options) {
  const {
    environmentIntensity = 1.15, roomEnvironmentSize = 512,
    sunIntensity = 3.6, shadowResolution = 4096, shadowExtent = 24,
    cascades = 4, shadowFar = 320, cascadeFade = true
  } = options;
  if (!Number.isFinite(environmentIntensity) || environmentIntensity < 0 || environmentIntensity > 16) {
    throw new RangeError("Environment intensity must be finite and in [0, 16].");
  }
  if (!Number.isInteger(roomEnvironmentSize) || roomEnvironmentSize < 64 || roomEnvironmentSize > 2048 ||
      (roomEnvironmentSize & (roomEnvironmentSize - 1)) !== 0) {
    throw new RangeError("Room environment PMREM size must be a power of two in [64, 2048].");
  }
  if (!Number.isFinite(sunIntensity) || sunIntensity < 0 || sunIntensity > 100) {
    throw new RangeError("Sun intensity must be finite and in [0, 100].");
  }
  if (!Number.isInteger(shadowResolution) || shadowResolution < 256 ||
      (shadowResolution & (shadowResolution - 1)) !== 0) {
    throw new RangeError("Shadow resolution must be a power of two of at least 256.");
  }
  if (!Number.isFinite(shadowExtent) || shadowExtent <= 0) {
    throw new RangeError("Shadow extent must be positive.");
  }
  if (!Number.isInteger(cascades) || cascades < 2 || cascades > 8) {
    throw new RangeError("Cascade count must be an integer from 2 to 8.");
  }
  if (!Number.isFinite(shadowFar) || shadowFar <= 0) {
    throw new RangeError("Shadow far distance must be positive.");
  }
  if (typeof cascadeFade !== "boolean") throw new TypeError("Cascade fade must be boolean.");
  return { environmentIntensity, roomEnvironmentSize, sunIntensity, shadowResolution, shadowExtent, cascades, shadowFar, cascadeFade };
}

export function createShowcaseScene(renderer, skyBackgroundTexture = null, options = {}) {
  if (!renderer?.hasInitialized?.()) throw new Error("Create the showcase only after the WebGPU renderer has initialized.");
  const quality = validateShowcaseOptions(options);
  const pmremGenerator = new PMREMGenerator(renderer);
  let roomEnvironment = null;
  let environmentTarget;
  try {
    pmremGenerator.compileEquirectangularShader();
    if (skyBackgroundTexture) {
      environmentTarget = pmremGenerator.fromEquirectangular(skyBackgroundTexture);
    } else {
      roomEnvironment = new RoomEnvironment();
      environmentTarget = pmremGenerator.fromScene(
        roomEnvironment, 0.04, 0.1, 100, { size: quality.roomEnvironmentSize }
      );
    }
  } finally {
    pmremGenerator.dispose();
  }

  const scene = new Scene();
  // Keep the atmosphere-derived PMREM as the material environment while
  // presenting the crystal against a dark, controlled showcase backdrop.
  scene.background = new Color("#020812");
  scene.fog = new FogExp2(new Color("#020812"), 0.018);
  scene.environment = environmentTarget.texture;
  // Keep global environment energy in one place; do not multiply it again
  // with arbitrary per-material envMapIntensity values.
  scene.environmentIntensity = quality.environmentIntensity;
  scene.userData.ggeLighting = Object.freeze({
    model: "metallic-roughness PBR",
    environment: "linear radiance, PMREM-prefiltered specular and diffuse IBL",
    environmentEnergy: "single scene-level multiplier; material envMapIntensity = 1",
    diffuseProbe: "atmosphere SH9 available for probe/GI consumers",
    specularPrefilter: "PMREM",
    bloom: "selective per-material HDR emission mask",
    cryosphere: "spectral snow albedo, grain-scale BSSRDF and dispersive ice transmission"
  });

  const camera = new PerspectiveCamera(42, 1, 0.05, 500);
  camera.position.set(3.05, 2.0, 6.25);
  camera.lookAt(0, 0.12, 0);
  const lighting = createLighting(scene, {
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
    new MeshPhysicalMaterial({
      color: new Color("#071321"),
      roughness: 0.24,
      metalness: 0.58,
      clearcoat: 0.92,
      clearcoatRoughness: 0.11
    })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.9;
  floor.receiveShadow = true;
  scene.add(floor);

  const opticalShowcase = createOpticalCrystalShowcase();
  scene.add(opticalShowcase.group);
  for (const source of opticalShowcase.bloomSources) {
    source.object.material.mrtNode = mrt({ bloomIntensity: float(source.intensity) });
  }
  const animatedObject = opticalShowcase.animatedObject;

  const left = new Mesh(
    new SphereGeometry(0.82, 72, 56),
    new MeshStandardMaterial({ color: 0xc18b68, metalness: 0.25, roughness: 0.34, envMapIntensity: 1 })
  );
  left.position.set(-3, 0, -0.5);
  left.castShadow = true;
  left.receiveShadow = true;
  scene.add(left);

  const right = new Mesh(
    new IcosahedronGeometry(0.92, 5),
    new MeshPhysicalMaterial({
      color: 0x789b9c, metalness: 0.42, roughness: 0.28,
      transmission: 0.08, thickness: 0.7, envMapIntensity: 1
    })
  );
  right.position.set(3.1, 0.12, -0.35);
  right.castShadow = true;
  right.receiveShadow = true;
  scene.add(right);


  // Snow accumulation and faceted ice are rendered through the existing
  // linear-HDR PBR, PMREM, CSM and path-traced material pipeline.
  const snowField = new Mesh(
    new SphereGeometry(1, 96, 64),
    createSnowMaterial({
      grainRadiusMm: 0.22,
      impurityPpm: 0.15,
      asymmetry: 0.84,
      thicknessMeters: 0.12
    })
  );
  snowField.name = "Spectral Snow Accumulation";
  snowField.position.set(-4.15, -0.47, -2.5);
  snowField.scale.set(2.25, 0.48, 1.7);
  snowField.castShadow = true;
  snowField.receiveShadow = true;
  scene.add(snowField);

  const snowCrystal = new Mesh(
    createSnowCrystalGeometry({ radius: 0.82, thickness: 0.045, branchLength: 0.2 }),
    createSnowMaterial({ grainRadiusMm: 0.08, impurityPpm: 0.02, roughness: 0.72 })
  );
  snowCrystal.name = "Sixfold Dendritic Snow Crystal";
  snowCrystal.position.set(-4.05, 0.045, -2.35);
  snowCrystal.rotation.x = -Math.PI / 2;
  snowCrystal.rotation.z = 0.18;
  snowCrystal.castShadow = true;
  scene.add(snowCrystal);

  const icePrism = new Mesh(
    createIceCrystalGeometry({ radius: 0.34, height: 2.05, topScale: 0.78 }),
    createIceMaterial({ thicknessMeters: 0.36, roughness: 0.065, clearcoat: 0.96, dispersion: 0.045 })
  );
  icePrism.name = "Dispersive Hexagonal Ice Crystal";
  icePrism.position.set(4.1, 0.12, -2.6);
  icePrism.rotation.z = 0.08;
  icePrism.castShadow = true;
  icePrism.receiveShadow = true;
  scene.add(icePrism);

  const iceShard = new Mesh(
    createIceCrystalGeometry({ radius: 0.19, height: 1.15, topScale: 0.48 }),
    createIceMaterial({ thicknessMeters: 0.12, roughness: 0.035, clearcoat: 1, dispersion: 0.055 })
  );
  iceShard.name = "Secondary Ice Facet";
  iceShard.position.set(4.62, -0.22, -2.15);
  iceShard.rotation.z = -0.42;
  iceShard.castShadow = true;
  scene.add(iceShard);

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

  const controlsFactory = (element) => {
    const controls = new OrbitControls(camera, element);
    controls.target.set(0, 0.08, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.055;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.28;
    controls.enablePan = true;
    controls.screenSpacePanning = true;
    controls.panSpeed = 0.62;
    controls.rotateSpeed = 0.58;
    controls.zoomSpeed = 0.78;
    controls.minDistance = 2.45;
    controls.maxDistance = 12;
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.update();
    return configureIdleAutoOrbit(controls);
  };

  return {
    scene, camera, animatedObject, lighting, controlsFactory, refreshEnvironment,
    update(deltaTime, elapsedTime) {
      opticalShowcase.update(deltaTime, elapsedTime);
    },
    dispose() {
      scene.environment = null;
      opticalShowcase.dispose();
      environmentTarget.dispose();
      lighting.csm.dispose();
      lighting.moon.removeFromParent();
      lighting.moon.target.removeFromParent();
      disposeSceneResources(scene);
      if (roomEnvironment) {
        disposeSceneResources(roomEnvironment);
        roomEnvironment.clear();
      }
      scene.clear();
    }
  };
}