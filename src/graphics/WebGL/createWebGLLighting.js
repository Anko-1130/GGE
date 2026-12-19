import { Color, DirectionalLight, Vector3 } from "three";
import { CSM } from "three/addons/csm/CSM.js";

export function hasWebGLShadowCameraChanged(previous, current) {
  if (!previous || !current || previous.length !== 16 || current.length !== 16) return true;
  for (let index = 0; index < 16; index += 1) {
    if (previous[index] !== current[index]) return true;
  }
  return false;
}

function normalizeDirection(direction) {
  if ((!Array.isArray(direction) && !ArrayBuffer.isView(direction)) ||
      direction.length !== 3 ||
      Array.from(direction).some(value => !Number.isFinite(value))) {
    throw new TypeError("WebGL sun direction must be a finite vec3.");
  }
  const length = Math.hypot(direction[0], direction[1], direction[2]);
  if (length <= 1e-12) throw new RangeError("WebGL sun direction cannot be zero.");
  return Array.from(direction, value => value / length);
}

/**
 * WebGL-native cascaded shadow maps using Three.js' WebGL CSM implementation.
 * The WebGPU CSMShadowNode is intentionally not used or wrapped.
 */
export function createWebGLLighting(scene, {
  camera,
  sunDirection = [0, 0.92, 0.392],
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
  if (!scene?.isScene || !camera?.isCamera) {
    throw new TypeError("createWebGLLighting requires a Scene and Camera.");
  }
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 100) {
    throw new RangeError("WebGL directional light intensity must be in [0, 100].");
  }
  if (!Number.isInteger(shadowResolution) || shadowResolution < 256 ||
      (shadowResolution & (shadowResolution - 1)) !== 0) {
    throw new RangeError("WebGL shadow resolution must be a power of two of at least 256.");
  }
  if (!Number.isFinite(shadowExtent) || shadowExtent <= 0 ||
      !Number.isFinite(shadowNear) || !Number.isFinite(shadowFar) ||
      shadowNear <= 0 || shadowFar <= shadowNear) {
    throw new RangeError("WebGL shadow camera and extent settings are invalid.");
  }
  if (!Number.isInteger(cascades) || cascades < 2 || cascades > 8) {
    throw new RangeError("WebGL CSM cascades must be an integer from 2 to 8.");
  }
  if (!["practical", "uniform", "logarithmic"].includes(cascadeMode)) {
    throw new RangeError("WebGL CSM mode must be practical, uniform or logarithmic.");
  }
  if (!Number.isFinite(normalBias) || normalBias < 0 ||
      !Number.isFinite(depthBias) || !Number.isFinite(shadowRadius) ||
      shadowRadius < 0 || shadowRadius > 8) {
    throw new RangeError("WebGL shadow bias and radius settings are invalid.");
  }

  const direction = normalizeDirection(sunDirection);
  const csm = new CSM({
    camera,
    parent: scene,
    cascades,
    maxFar: Math.min(shadowFar, camera.far),
    mode: cascadeMode,
    shadowMapSize: shadowResolution,
    shadowBias: depthBias,
    lightDirection: new Vector3(...direction),
    lightIntensity: intensity,
    lightNear: shadowNear,
    lightFar: shadowFar,
    lightMargin: shadowExtent * 2
  });
  csm.fade = cascadeFade;
  for (const light of csm.lights) {
    // Keep the lights visible to both the main camera and the selective
    // bloom camera, without removing them from the default scene layer.
    light.layers.enable(1);
    light.color.set(0xffe8c9);
    light.shadow.normalBias = normalBias;
    light.shadow.bias = depthBias;
    light.shadow.radius = shadowRadius;
    light.shadow.mapSize.set(shadowResolution, shadowResolution);
  }
  const lastCameraWorld = new Float64Array(16);
  const lastCameraProjection = new Float64Array(16);
  const storeCameraMatrices = () => {
    lastCameraWorld.set(camera.matrixWorld.elements);
    lastCameraProjection.set(camera.projectionMatrix.elements);
  };
  const refreshCascadeFrame = () => {
    camera.updateMatrixWorld();
    csm.updateFrustums();
    csm.update();
    storeCameraMatrices();
  };
  refreshCascadeFrame();

  const moon = new DirectionalLight(0x9dbbff, 0);
  moon.name = "GGE WebGL Lunar Fill";
  moon.layers.enable(1);
  moon.castShadow = false;
  moon.position.set(...direction).multiplyScalar(-80);
  moon.target.position.set(0, 0, 0);
  scene.add(moon, moon.target);
  let disposed = false;

  return Object.freeze({
    csm,
    moon,
    sunDirection: Object.freeze([...direction]),
    update() {
      if (disposed) return false;
      camera.updateMatrixWorld();
      const projectionChanged = hasWebGLShadowCameraChanged(
        lastCameraProjection,
        camera.projectionMatrix.elements
      );
      const worldChanged = hasWebGLShadowCameraChanged(
        lastCameraWorld,
        camera.matrixWorld.elements
      );
      if (!projectionChanged && !worldChanged) return false;
      if (projectionChanged) csm.updateFrustums();
      csm.update();
      storeCameraMatrices();
      return true;
    },
    setSunDirection(
      nextDirection,
      nextIntensity = intensity,
      moonIntensity = moon.intensity,
      nextMoonDirection = null,
      nextColor = null
    ) {
      if (disposed) throw new Error("WebGL lighting has been disposed.");
      const next = normalizeDirection(nextDirection);
      const moonDirection = nextMoonDirection === null
        ? next.map(value => -value)
        : normalizeDirection(nextMoonDirection);
      if (!Number.isFinite(nextIntensity) || nextIntensity < 0 || nextIntensity > 100 ||
          !Number.isFinite(moonIntensity) || moonIntensity < 0 || moonIntensity > 1) {
        throw new RangeError("WebGL sun/moon intensities are outside their valid ranges.");
      }
      if (nextColor !== null && typeof nextColor !== "string" && !nextColor?.isColor &&
          !(typeof nextColor === "number" && Number.isFinite(nextColor))) {
        throw new TypeError("WebGL sun color must be a Color, finite hex value or CSS color string.");
      }
      csm.lightDirection.set(...next);
      csm.lightIntensity = nextIntensity;
      for (const light of csm.lights) {
        light.intensity = nextIntensity;
        if (nextColor !== null) light.color.set(nextColor);
      }
      moon.position.set(...moonDirection).multiplyScalar(80);
      moon.intensity = moonIntensity;
      refreshCascadeFrame();
      return Object.freeze([...next]);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      csm.dispose();
      csm.remove();
      moon.removeFromParent();
      moon.target.removeFromParent();
    }
  });
}
