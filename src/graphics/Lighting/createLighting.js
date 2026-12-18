import { DirectionalLight } from "three/webgpu";

const DEFAULT_SUN_DIRECTION = Object.freeze([0, 0.92, 0.392]);

function normalizeDirection(direction) {
  if (!Array.isArray(direction) || direction.length !== 3 || direction.some((value) => !Number.isFinite(value))) {
    throw new TypeError("Sun direction must be a finite vec3.");
  }
  const length = Math.hypot(...direction);
  if (length <= 1e-12) throw new RangeError("Sun direction cannot be zero.");
  return direction.map((value) => value / length);
}

export function createLighting(scene, {
  sunDirection = DEFAULT_SUN_DIRECTION,
  intensity = 3.6,
  shadowResolution = 2048
} = {}) {
  if (!scene?.isScene) throw new TypeError("createLighting requires a Three.js Scene.");
  if (!Number.isFinite(intensity) || intensity < 0) throw new RangeError("Directional light intensity must be non-negative.");
  if (!Number.isInteger(shadowResolution) || shadowResolution < 256 ||
      (shadowResolution & (shadowResolution - 1)) !== 0) {
    throw new RangeError("Shadow resolution must be a power of two of at least 256.");
  }

  const direction = normalizeDirection(sunDirection);
  const key = new DirectionalLight(0xffe8c9, intensity);
  key.name = "GGE Solar Key";
  key.position.set(...direction).multiplyScalar(100);
  key.target.position.set(0, 0, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(shadowResolution, shadowResolution);
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 140;
  key.shadow.camera.left = -28;
  key.shadow.camera.right = 28;
  key.shadow.camera.top = 28;
  key.shadow.camera.bottom = -28;
  key.shadow.normalBias = 0.02;
  key.shadow.bias = -0.0001;
  scene.add(key, key.target);

  return Object.freeze({ key, sunDirection: Object.freeze(direction) });
}
