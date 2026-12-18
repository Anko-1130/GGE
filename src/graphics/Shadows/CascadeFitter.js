import {
  Matrix4,
  OrthographicCamera,
  PerspectiveCamera,
  Vector3,
  WebGPUCoordinateSystem
} from "three";

const ORIGIN = new Vector3(0, 0, 0);
const WORLD_UP = new Vector3(0, 1, 0);
const ALTERNATE_UP = new Vector3(0, 0, 1);

export function getFrustumSliceCorners(camera, splitNear, splitFar) {
  if (!camera?.isCamera) throw new TypeError("Cascade fitting requires a Three.js Camera.");
  if (!Number.isFinite(splitNear) || !Number.isFinite(splitFar) ||
      splitNear <= 0 || splitFar <= splitNear) {
    throw new RangeError("Cascade split requires finite 0 < near < far.");
  }
  camera.updateWorldMatrix(true, false);

  const corners = [];
  if (camera.isPerspectiveCamera) {
    const effectiveFov = camera.getEffectiveFOV() * Math.PI / 180;
    const tangent = Math.tan(effectiveFov * 0.5);
    for (const distance of [splitNear, splitFar]) {
      const halfHeight = tangent * distance;
      const halfWidth = halfHeight * camera.aspect;
      for (const x of [-1, 1]) {
        for (const y of [-1, 1]) {
          corners.push(new Vector3(x * halfWidth, y * halfHeight, -distance).applyMatrix4(camera.matrixWorld));
        }
      }
    }
  } else if (camera.isOrthographicCamera) {
    for (const distance of [splitNear, splitFar]) {
      for (const x of [camera.left, camera.right]) {
        for (const y of [camera.bottom, camera.top]) {
          corners.push(new Vector3(x, y, -distance).applyMatrix4(camera.matrixWorld));
        }
      }
    }
  } else {
    throw new TypeError("Cascade fitting supports PerspectiveCamera and OrthographicCamera.");
  }
  return corners;
}

export function fitDirectionalCascade(camera, lightDirection, splitNear, splitFar, {
  resolution = 2048,
  margin = 1.08,
  depthPadding = 2
} = {}) {
  if (!Array.isArray(lightDirection) || lightDirection.length !== 3 ||
      lightDirection.some((value) => !Number.isFinite(value))) {
    throw new TypeError("Directional light direction must be a finite vec3.");
  }
  const direction = new Vector3(...lightDirection);
  if (direction.lengthSq() < 1e-12) throw new RangeError("Directional light direction cannot be zero.");
  direction.normalize();

  if (!Number.isInteger(resolution) || resolution < 128 || (resolution & (resolution - 1)) !== 0) {
    throw new RangeError("Cascade resolution must be a power of two and at least 128.");
  }
  if (!Number.isFinite(margin) || margin < 1 || margin > 2) throw new RangeError("Cascade margin must be in [1, 2].");
  if (!Number.isFinite(depthPadding) || depthPadding < 0) throw new RangeError("Cascade depthPadding must be non-negative.");

  const corners = getFrustumSliceCorners(camera, splitNear, splitFar);
  const center = corners.reduce((sum, corner) => sum.add(corner), new Vector3()).multiplyScalar(1 / corners.length);
  let rawRadius = 0;
  for (const corner of corners) rawRadius = Math.max(rawRadius, corner.distanceTo(center));
  const radius = Math.max(0.01, Math.ceil(rawRadius * 16) / 16) * margin;

  const up = Math.abs(direction.dot(WORLD_UP)) > 0.98 ? ALTERNATE_UP : WORLD_UP;
  const lightWorldRotation = new Matrix4().lookAt(ORIGIN, direction, up);
  const lightViewRotation = lightWorldRotation.clone().invert();
  const centerInLightSpace = center.clone().applyMatrix4(lightViewRotation);
  const worldUnitsPerTexel = (radius * 2) / resolution;
  const snappedX = Math.round(centerInLightSpace.x / worldUnitsPerTexel) * worldUnitsPerTexel;
  const snappedY = Math.round(centerInLightSpace.y / worldUnitsPerTexel) * worldUnitsPerTexel;
  const extent = radius + worldUnitsPerTexel * 0.5;

  const lightView = lightViewRotation.clone();
  const elements = lightView.elements;
  elements[12] = -snappedX;
  elements[13] = -snappedY;
  elements[14] = -centerInLightSpace.z - radius - depthPadding;

  let minimumZ = Infinity;
  let maximumZ = -Infinity;
  let requiredExtent = radius;
  for (const corner of corners) {
    const lightSpace = corner.clone().applyMatrix4(lightView);
    minimumZ = Math.min(minimumZ, lightSpace.z);
    maximumZ = Math.max(maximumZ, lightSpace.z);
    requiredExtent = Math.max(requiredExtent, Math.abs(lightSpace.x), Math.abs(lightSpace.y));
  }
  const fittedExtent = Math.ceil((requiredExtent + worldUnitsPerTexel * 0.5) * 16) / 16;

  const near = Math.max(0.01, -maximumZ - depthPadding);
  const far = Math.max(near + 0.01, -minimumZ + depthPadding);
  const coordinateSystem = camera.coordinateSystem ?? WebGPUCoordinateSystem;
  const reversedDepth = camera.reversedDepth === true;
  const lightProjection = new Matrix4().makeOrthographic(
    -fittedExtent, fittedExtent, fittedExtent, -fittedExtent, near, far,
    coordinateSystem, reversedDepth
  );
  const lightViewProjection = new Matrix4().multiplyMatrices(lightProjection, lightView);

  return Object.freeze({
    splitNear,
    splitFar,
    resolution,
    radius,
    extent: fittedExtent,
    worldUnitsPerTexel,
    snappedCenter: Object.freeze([snappedX, snappedY]),
    near,
    far,
    lightViewMatrix: lightView,
    lightProjectionMatrix: lightProjection,
    lightViewProjectionMatrix: lightViewProjection,
    corners: Object.freeze(corners)
  });
}