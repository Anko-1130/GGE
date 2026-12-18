import {
  Color, IcosahedronGeometry, Mesh, MeshPhysicalMaterial, MeshStandardMaterial,
  PerspectiveCamera, PlaneGeometry, PMREMGenerator, Scene, SphereGeometry, TorusKnotGeometry
} from "three/webgpu";
import { float, mrt } from "three/tsl";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createLighting } from "./Lighting/createLighting.js";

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
  scene.background = skyBackgroundTexture || new Color("#080b11");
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
    bloom: "selective per-material HDR emission mask"
  });

  const camera = new PerspectiveCamera(48, 1, 0.05, 500);
  camera.position.set(8.4, 5.8, 10.8);
  camera.lookAt(0, 1, 0);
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
    new MeshStandardMaterial({ color: 0x111722, roughness: 0.82, metalness: 0.02 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.9;
  floor.receiveShadow = true;
  scene.add(floor);

  const heroMaterial = new MeshPhysicalMaterial({
    color: new Color("#93aee8"), metalness: 0.72, roughness: 0.2,
    clearcoat: 0.8, clearcoatRoughness: 0.12,
    emissive: new Color("#102c55"), emissiveIntensity: 1.1, envMapIntensity: 1
  });
  heroMaterial.mrtNode = mrt({ bloomIntensity: float(0.85) });
  const animatedObject = new Mesh(new TorusKnotGeometry(1.12, 0.34, 320, 40, 2, 3), heroMaterial);
  animatedObject.name = "Aether Hero Knot";
  animatedObject.position.set(0, 1.15, 0);
  animatedObject.castShadow = true;
  animatedObject.receiveShadow = true;
  scene.add(animatedObject);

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
    controls.target.set(0, 0.7, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 3.2;
    controls.maxDistance = 32;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.update();
    return controls;
  };

  return {
    scene, camera, animatedObject, lighting, controlsFactory, refreshEnvironment,
    dispose() {
      scene.environment = null;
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