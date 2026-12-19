const EPSILON = 1e-8;
const TYPE_CODES = Object.freeze({
  sphere: 0,
  roundedBox: 1,
  capsule: 2,
  torus: 3
});

function vector3(value, label) {
  if (!Array.isArray(value) || value.length !== 3 ||
      value.some((component) => !Number.isFinite(component) || !Number.isFinite(Math.fround(component)))) {
    throw new TypeError(label + " must be a finite float32 vec3.");
  }
  return Object.freeze([...value]);
}
function positive(value, label, allowZero = false) {
  if (!Number.isFinite(value) || (allowZero ? value < 0 : value <= 0) ||
      !Number.isFinite(Math.fround(value))) {
    throw new RangeError(label + " must be a finite float32 " + (allowZero ? "non-negative value." : "positive value."));
  }
  return value;
}

export function createSDFScene(sourcePrimitives) {
  if (!Array.isArray(sourcePrimitives) || sourcePrimitives.length < 1) {
    throw new TypeError("SDF scene requires at least one primitive.");
  }
  const primitives = sourcePrimitives.map((source, index) => {
    if (!source || typeof source !== "object") {
      throw new TypeError("SDF primitive " + index + " must be an object.");
    }
    const type = source.type;
    if (!Object.hasOwn(TYPE_CODES, type)) throw new RangeError("Unsupported SDF primitive type: " + type);
    const materialId = source.materialId ?? 0;
    if (!Number.isSafeInteger(materialId) || materialId < 0 || materialId > 0xffffffff) {
      throw new RangeError("SDF materialId must be a uint32.");
    }

    switch (type) {
      case "sphere":
        return Object.freeze({
          type,
          materialId,
          center: vector3(source.center, "Sphere center"),
          radius: positive(source.radius, "Sphere radius")
        });
      case "roundedBox": {
        const halfExtents = vector3(source.halfExtents, "Rounded-box half extents");
        if (halfExtents.some((value) => value <= 0)) {
          throw new RangeError("Rounded-box half extents must be positive.");
        }
        const rounding = positive(source.rounding ?? 0, "Rounded-box rounding", true);
        if (rounding >= Math.min(...halfExtents)) {
          throw new RangeError("Rounded-box rounding must be smaller than each half extent.");
        }
        return Object.freeze({
          type,
          materialId,
          center: vector3(source.center, "Rounded-box center"),
          halfExtents,
          rounding
        });
      }
      case "capsule": {
        const a = vector3(source.a, "Capsule endpoint A");
        const b = vector3(source.b, "Capsule endpoint B");
        if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) <= EPSILON) {
          throw new RangeError("Capsule endpoints must not coincide.");
        }
        return Object.freeze({
          type,
          materialId,
          a,
          b,
          radius: positive(source.radius, "Capsule radius")
        });
      }
      case "torus": {
        const majorRadius = positive(source.majorRadius, "Torus major radius");
        const minorRadius = positive(source.minorRadius, "Torus minor radius");
        if (minorRadius >= majorRadius) {
          throw new RangeError("Torus minor radius must be smaller than its major radius.");
        }
        return Object.freeze({
          type,
          materialId,
          center: vector3(source.center, "Torus center"),
          majorRadius,
          minorRadius
        });
      }
      default:
        throw new Error("Unreachable SDF primitive type.");
    }
  });
  return Object.freeze({ primitives: Object.freeze(primitives) });
}

function distanceToPrimitive(point, primitive) {
  switch (primitive.type) {
    case "sphere":
      return Math.hypot(
        point[0] - primitive.center[0],
        point[1] - primitive.center[1],
        point[2] - primitive.center[2]
      ) - primitive.radius;
    case "roundedBox": {
      const q = [
        Math.abs(point[0] - primitive.center[0]) - primitive.halfExtents[0] + primitive.rounding,
        Math.abs(point[1] - primitive.center[1]) - primitive.halfExtents[1] + primitive.rounding,
        Math.abs(point[2] - primitive.center[2]) - primitive.halfExtents[2] + primitive.rounding
      ];
      const outside = Math.hypot(
        Math.max(q[0], 0),
        Math.max(q[1], 0),
        Math.max(q[2], 0)
      );
      return outside + Math.min(Math.max(q[0], q[1], q[2]), 0) - primitive.rounding;
    }
    case "capsule": {
      const pa = [
        point[0] - primitive.a[0],
        point[1] - primitive.a[1],
        point[2] - primitive.a[2]
      ];
      const ba = [
        primitive.b[0] - primitive.a[0],
        primitive.b[1] - primitive.a[1],
        primitive.b[2] - primitive.a[2]
      ];
      const denominator = ba[0] * ba[0] + ba[1] * ba[1] + ba[2] * ba[2];
      const h = Math.max(0, Math.min(1,
        (pa[0] * ba[0] + pa[1] * ba[1] + pa[2] * ba[2]) / denominator
      ));
      return Math.hypot(
        pa[0] - ba[0] * h,
        pa[1] - ba[1] * h,
        pa[2] - ba[2] * h
      ) - primitive.radius;
    }
    case "torus": {
      const x = point[0] - primitive.center[0];
      const y = point[1] - primitive.center[1];
      const z = point[2] - primitive.center[2];
      return Math.hypot(Math.hypot(x, z) - primitive.majorRadius, y) - primitive.minorRadius;
    }
    default:
      throw new Error("Unsupported SDF primitive.");
  }
}

export function evaluateSDFScene(scene, point) {
  if (!scene || !Array.isArray(scene.primitives) || scene.primitives.length < 1) {
    throw new TypeError("A valid SDF scene is required.");
  }
  if (!Array.isArray(point) || point.length !== 3 || point.some((value) => !Number.isFinite(value))) {
    throw new TypeError("SDF evaluation point must be a finite vec3.");
  }
  let minimumDistance = Infinity;
  let primitiveIndex = -1;
  let materialId = 0;
  for (let index = 0; index < scene.primitives.length; index += 1) {
    const distance = distanceToPrimitive(point, scene.primitives[index]);
    if (distance < minimumDistance) {
      minimumDistance = distance;
      primitiveIndex = index;
      materialId = scene.primitives[index].materialId;
    }
  }
  return Object.freeze({ distance: minimumDistance, primitiveIndex, materialId });
}

export function estimateSDFNormal(scene, point, epsilon = 1e-4) {
  positive(epsilon, "SDF normal epsilon");
  const x = [epsilon, 0, 0];
  const y = [0, epsilon, 0];
  const z = [0, 0, epsilon];
  const dx = evaluateSDFScene(scene, [point[0] + x[0], point[1], point[2]]).distance -
    evaluateSDFScene(scene, [point[0] - x[0], point[1], point[2]]).distance;
  const dy = evaluateSDFScene(scene, [point[0], point[1] + y[1], point[2]]).distance -
    evaluateSDFScene(scene, [point[0], point[1] - y[1], point[2]]).distance;
  const dz = evaluateSDFScene(scene, [point[0], point[1], point[2] + z[2]]).distance -
    evaluateSDFScene(scene, [point[0], point[1], point[2] - z[2]]).distance;
  const length = Math.hypot(dx, dy, dz);
  if (length <= EPSILON) return Object.freeze([0, 1, 0]);
  return Object.freeze([dx / length, dy / length, dz / length]);
}

/**
 * Sphere traces a union of 1-Lipschitz analytic SDF primitives. Directions are
 * normalized, so the returned distance is in world units. The safety factor
 * must not exceed one; a conservative factor below one trades steps for margin.
 */
export function marchSDFRay(scene, ray, {
  tMin = 0,
  tMax = 10000,
  epsilon = 0.001,
  stepScale = 0.8,
  maxSteps = 256,
  minStep = 0.0001
} = {}) {
  if (!ray || !Array.isArray(ray.origin) || ray.origin.length !== 3 ||
      !Array.isArray(ray.direction) || ray.direction.length !== 3 ||
      [...ray.origin, ...ray.direction].some((value) => !Number.isFinite(value))) {
    throw new TypeError("SDF ray origin and direction must be finite vec3 arrays.");
  }
  const directionLength = Math.hypot(...ray.direction);
  if (directionLength <= EPSILON) throw new RangeError("SDF ray direction cannot be zero.");
  if (!Number.isFinite(tMin) || tMin < 0 || !Number.isFinite(tMax) || tMax <= tMin) {
    throw new RangeError("SDF ray interval must be finite with 0 <= tMin < tMax.");
  }
  positive(epsilon, "SDF hit epsilon");
  positive(minStep, "SDF minimum step");
  if (minStep > epsilon) throw new RangeError("SDF minimum step must not exceed the hit epsilon.");
  if (!Number.isFinite(stepScale) || stepScale <= 0 || stepScale > 1) {
    throw new RangeError("SDF stepScale must be in (0, 1].");
  }
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 4096) {
    throw new RangeError("SDF maxSteps must be an integer in [1, 4096].");
  }

  const direction = ray.direction.map((value) => value / directionLength);
  let distanceAlongRay = tMin;
  for (let step = 0; step < maxSteps && distanceAlongRay <= tMax; step += 1) {
    const point = [
      ray.origin[0] + direction[0] * distanceAlongRay,
      ray.origin[1] + direction[1] * distanceAlongRay,
      ray.origin[2] + direction[2] * distanceAlongRay
    ];
    const sample = evaluateSDFScene(scene, point);
    if (Math.abs(sample.distance) <= epsilon) {
      const normal = estimateSDFNormal(scene, point, Math.max(epsilon * 0.5, 1e-5));
      return Object.freeze({
        distance: distanceAlongRay,
        point: Object.freeze(point),
        normal,
        primitiveIndex: sample.primitiveIndex,
        materialId: sample.materialId,
        steps: step + 1,
        status: "hit"
      });
    }
    distanceAlongRay += Math.max(Math.abs(sample.distance) * stepScale, minStep);
  }
  return null;
}

export function packSDFPrimitives(scene) {
  if (!scene || !Array.isArray(scene.primitives) || scene.primitives.length < 1) {
    throw new TypeError("packSDFPrimitives requires a non-empty SDF scene.");
  }
  const words = new Uint32Array(scene.primitives.length * 16);
  const floats = new Float32Array(words.buffer);
  scene.primitives.forEach((primitive, index) => {
    const offset = index * 16;
    words[offset] = TYPE_CODES[primitive.type];
    words[offset + 1] = primitive.materialId;
    switch (primitive.type) {
      case "sphere":
        floats.set([...primitive.center, primitive.radius], offset + 4);
        break;
      case "roundedBox":
        floats.set([...primitive.center, 0], offset + 4);
        floats.set([...primitive.halfExtents, primitive.rounding], offset + 8);
        break;
      case "capsule":
        floats.set([...primitive.a, primitive.radius], offset + 4);
        floats.set([...primitive.b, 0], offset + 8);
        break;
      case "torus":
        floats.set([...primitive.center, primitive.majorRadius], offset + 4);
        floats.set([primitive.minorRadius, 0, 0, 0], offset + 8);
        break;
      default:
        throw new Error("Unsupported SDF primitive.");
    }
  });
  return Object.freeze({
    words,
    primitiveCount: scene.primitives.length,
    strideBytes: 64
  });
}
