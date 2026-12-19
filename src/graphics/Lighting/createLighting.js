import { Color, DirectionalLight } from "three/webgpu";
import { CSMShadowNode } from "three/addons/csm/CSMShadowNode.js";

const DEFAULT_SUN_DIRECTION = Object.freeze([0, 0.92, 0.392]);

function normalizeDirection(direction) {
  if ((!Array.isArray(direction) && !ArrayBuffer.isView(direction)) ||
      direction.length !== 3 || Array.from(direction).some((value) => !Number.isFinite(value))) {
    throw new TypeError("Sun direction must be a finite vec3.");
  }
  const length = Math.hypot(direction[0], direction[1], direction[2]);
  if (length <= 1e-12) throw new RangeError("Sun direction cannot be zero.");
  return [direction[0] / length, direction[1] / length, direction[2] / length];
}

export function createLighting(scene, {
  camera,
  sunDirection = DEFAULT_SUN_DIRECTION,
  intensity = 3.6,
  shadowResolution = 4096,
  shadowExtent = 24,
  shadowNear = 0.1,
  shadowFar = 320,
  cascades = 4,
  cascadeFade = true,
  cascadeMode = "practical",
  normalBias = 0.008,
  depthBias = -0.00005,
  shadowRadius = 3
} = {}) {
  if (!scene?.isScene) throw new TypeError("createLighting requires a Three.js Scene.");
  if (!camera?.isCamera) throw new TypeError("createLighting requires the active view camera for CSM.");
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 100) throw new RangeError("Directional light intensity must be in [0, 100].");
  if (!Number.isInteger(shadowResolution) || shadowResolution < 256 ||
      (shadowResolution & (shadowResolution - 1)) !== 0) {
    throw new RangeError("Shadow resolution must be a power of two of at least 256.");
  }
  if (!Number.isFinite(shadowExtent) || shadowExtent <= 0) throw new RangeError("Shadow extent must be positive.");
  if (!Number.isFinite(shadowNear) || !Number.isFinite(shadowFar) || shadowNear <= 0 || shadowFar <= shadowNear) {
    throw new RangeError("Shadow camera requires finite 0 < near < far.");
  }
  if (!Number.isInteger(cascades) || cascades < 2 || cascades > 8) {
    throw new RangeError("CSM cascade count must be an integer from 2 to 8.");
  }
  if (!["practical", "uniform", "logarithmic"].includes(cascadeMode)) {
    throw new RangeError("CSM mode must be practical, uniform or logarithmic.");
  }
  if (!Number.isFinite(normalBias) || normalBias < 0 || !Number.isFinite(depthBias)) {
    throw new RangeError("Shadow biases must be finite and normalBias must be non-negative.");
  }
  if (!Number.isFinite(shadowRadius) || shadowRadius < 0 || shadowRadius > 8) {
    throw new RangeError("Shadow radius must be in [0, 8].");
  }

  const direction = normalizeDirection(sunDirection);
  const key = new DirectionalLight(0xffe8c9, intensity);
  key.name = "GGE Solar Key";
  key.position.set(...direction).multiplyScalar(100);
  key.target.position.set(0, 0, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(shadowResolution, shadowResolution);
  key.shadow.camera.near = shadowNear;
  key.shadow.camera.far = shadowFar;
  key.shadow.normalBias = normalBias;
  key.shadow.bias = depthBias;
  key.shadow.radius = shadowRadius;
  key.shadow.autoUpdate = true;
  key.shadow.needsUpdate = true;

  const csm = new CSMShadowNode(key, {
    cascades,
    maxFar: Math.min(shadowFar, camera.far),
    mode: cascadeMode,
    lightMargin: shadowExtent * 2
  });
  csm.camera = camera;
  csm.fade = cascadeFade;
  key.shadow.shadowNode = csm;
  const moon = new DirectionalLight(0x9dbbff, 0);
  moon.name = "GGE Lunar Fill";
  moon.castShadow = false;
  moon.position.set(...direction).multiplyScalar(-80);
  moon.target.position.set(0, 0, 0);
  scene.add(key, key.target, moon, moon.target);

  function setSunDirection(nextDirection, nextIntensity = key.intensity, nextColor = null, moonIntensity = moon.intensity, nextMoonDirection = null) {
    const normalized = normalizeDirection(nextDirection);
    const normalizedMoon = nextMoonDirection === null
      ? normalized.map(value => -value)
      : normalizeDirection(nextMoonDirection);
    if (!Number.isFinite(nextIntensity) || nextIntensity < 0 || nextIntensity > 100) {
      throw new RangeError("Directional light intensity must be in [0, 100].");
    }
    if (!Number.isFinite(moonIntensity) || moonIntensity < 0 || moonIntensity > 1) {
      throw new RangeError("Moon fill intensity must be in [0, 1].");
    }
    if (nextColor !== null && typeof nextColor !== "string" && !nextColor?.isColor &&
        !(typeof nextColor === "number" && Number.isFinite(nextColor))) {
      throw new TypeError("Sun color must be a Three.js color, finite hex value or CSS color string.");
    }
    key.position.set(...normalized).multiplyScalar(100);
    key.intensity = nextIntensity;
    if (nextColor !== null) key.color.set(nextColor);
    moon.position.set(...normalizedMoon).multiplyScalar(80);
    moon.intensity = moonIntensity;
    // CSMShadowNode allocates its main frustum lazily during shader setup.
    // Before that point, the updated light direction is used by the initial fit.
    if (csm.mainFrustum) {
      camera.updateProjectionMatrix();
      csm.updateFrustums();
    }
    return Object.freeze([...normalized]);
  }

  return Object.freeze({
    key,
    moon,
    csm,
    setSunDirection,
    sunDirection: Object.freeze(direction),
    shadow: Object.freeze({
      resolution: shadowResolution,
      extent: shadowExtent,
      near: shadowNear,
      far: shadowFar,
      cascades,
      cascadeFade,
      cascadeMode,
      normalBias,
      depthBias,
      radius: shadowRadius
    })
  });
}
