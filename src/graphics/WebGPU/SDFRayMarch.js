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


function primitiveBounds(primitive) {
  let min, max, center;
  switch (primitive.type) {
    case "sphere":
      min = primitive.center.map(value => value - primitive.radius);
      max = primitive.center.map(value => value + primitive.radius);
      break;
    case "roundedBox":
      min = primitive.center.map((value, axis) => value - primitive.halfExtents[axis]);
      max = primitive.center.map((value, axis) => value + primitive.halfExtents[axis]);
      break;
    case "capsule":
      min = [0, 1, 2].map(axis => Math.min(primitive.a[axis], primitive.b[axis]) - primitive.radius);
      max = [0, 1, 2].map(axis => Math.max(primitive.a[axis], primitive.b[axis]) + primitive.radius);
      break;
    case "torus": {
      const extent = primitive.majorRadius + primitive.minorRadius;
      min = [primitive.center[0] - extent, primitive.center[1] - primitive.minorRadius, primitive.center[2] - extent];
      max = [primitive.center[0] + extent, primitive.center[1] + primitive.minorRadius, primitive.center[2] + extent];
      break;
    }
    default: throw new Error("Unsupported SDF primitive.");
  }
  center = min.map((value, axis) => (value + max[axis]) * 0.5);
  return { min, max, center };
}

function unionBounds(indices, bounds) {
  const first = bounds[indices[0]];
  const result = { min: [...first.min], max: [...first.max] };
  for (let i = 1; i < indices.length; i += 1) {
    const current = bounds[indices[i]];
    for (let axis = 0; axis < 3; axis += 1) {
      result.min[axis] = Math.min(result.min[axis], current.min[axis]);
      result.max[axis] = Math.max(result.max[axis], current.max[axis]);
    }
  }
  return result;
}

function buildSDFHierarchy(primitives, { maxLeafPrimitives = 4, maxDepth = 60 } = {}) {
  if (!Number.isSafeInteger(maxLeafPrimitives) || maxLeafPrimitives < 1 || maxLeafPrimitives > 64) {
    throw new RangeError("SDF hierarchy leaf size must be in [1, 64].");
  }
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || maxDepth > 60) {
    throw new RangeError("SDF hierarchy maximum depth must be in [1, 60].");
  }
  const bounds = primitives.map(primitiveBounds);
  const nodes = [];
  const orderedPrimitiveIndices = [];
  const build = (indices, depth) => {
    const nodeIndex = nodes.length;
    nodes.push(null);
    const nodeBounds = unionBounds(indices, bounds);
    if (indices.length <= maxLeafPrimitives || depth >= maxDepth) {
      const firstPrimitive = orderedPrimitiveIndices.length;
      orderedPrimitiveIndices.push(...indices);
      nodes[nodeIndex] = {
        min: nodeBounds.min,
        max: nodeBounds.max,
        leftChild: 0xffffffff,
        rightChild: 0xffffffff,
        firstPrimitive,
        primitiveCount: indices.length
      };
      return nodeIndex;
    }
    const extents = nodeBounds.max.map((value, axis) => value - nodeBounds.min[axis]);
    let axis = 0;
    if (extents[1] > extents[axis]) axis = 1;
    if (extents[2] > extents[axis]) axis = 2;
    const sorted = [...indices].sort((a, b) =>
      bounds[a].center[axis] - bounds[b].center[axis] || a - b
    );
    const middle = Math.floor(sorted.length / 2);
    const leftChild = build(sorted.slice(0, middle), depth + 1);
    const rightChild = build(sorted.slice(middle), depth + 1);
    nodes[nodeIndex] = {
      min: nodeBounds.min,
      max: nodeBounds.max,
      leftChild,
      rightChild,
      firstPrimitive: 0,
      primitiveCount: 0
    };
    return nodeIndex;
  };
  build(Array.from({ length: primitives.length }, (_, index) => index), 0);
  return Object.freeze({
    nodes: Object.freeze(nodes.map(node => Object.freeze({
      ...node, min: Object.freeze([...node.min]), max: Object.freeze([...node.max])
    }))),
    orderedPrimitiveIndices: Object.freeze(orderedPrimitiveIndices),
    maxLeafPrimitives
  });
}

function lowerBoundToSDFBounds(point, bounds) {
  let outsideSquared = 0;
  let farthestSquared = 0;
  for (let axis = 0; axis < 3; axis += 1) {
    const value = point[axis];
    const below = Math.max(bounds.min[axis] - value, 0);
    const above = Math.max(value - bounds.max[axis], 0);
    const outside = Math.max(below, above);
    outsideSquared += outside * outside;
    const farthest = Math.max(Math.abs(value - bounds.min[axis]), Math.abs(value - bounds.max[axis]));
    farthestSquared += farthest * farthest;
  }
  return outsideSquared > 0 ? Math.sqrt(outsideSquared) : -Math.sqrt(farthestSquared);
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
  const frozenPrimitives = Object.freeze(primitives);\n  const hierarchy = buildSDFHierarchy(primitives);\n  return Object.freeze({ primitives: frozenPrimitives, hierarchy });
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
  const hierarchy = scene.hierarchy ?? buildSDFHierarchy(scene.primitives);
  const stack = [0];
  while (stack.length) {
    const nodeIndex = stack.pop();
    const node = hierarchy.nodes[nodeIndex];
    if (!node || lowerBoundToSDFBounds(point, node) >= minimumDistance) continue;
    if (node.primitiveCount > 0) {
      for (let offset = 0; offset < node.primitiveCount; offset += 1) {
        const originalIndex = hierarchy.orderedPrimitiveIndices[node.firstPrimitive + offset];
        const primitive = scene.primitives[originalIndex];
        const distance = distanceToPrimitive(point, primitive);
        if (distance < minimumDistance) {
          minimumDistance = distance;
          primitiveIndex = originalIndex;
          materialId = primitive.materialId;
        }
      }
    } else {
      if (node.rightChild !== 0xffffffff) stack.push(node.rightChild);
      if (node.leftChild !== 0xffffffff) stack.push(node.leftChild);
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
  const hierarchy = scene.hierarchy ?? buildSDFHierarchy(scene.primitives);
  const words = new Uint32Array(scene.primitives.length * 16);
  const floats = new Float32Array(words.buffer);
  hierarchy.orderedPrimitiveIndices.forEach((originalIndex, index) => {
    const primitive = scene.primitives[originalIndex];
    const offset = index * 16;
    words[offset] = TYPE_CODES[primitive.type];
    words[offset + 1] = primitive.materialId;
    words[offset + 2] = originalIndex;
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
    strideBytes: 64,
    nodeWords: packSDFHierarchy(hierarchy),
    nodeCount: hierarchy.nodes.length,
    nodeStrideBytes: 48
  });
}

export function packSDFHierarchy(hierarchy) {
  if (!hierarchy || !Array.isArray(hierarchy.nodes) || hierarchy.nodes.length < 1) {
    throw new TypeError("A non-empty SDF hierarchy is required.");
  }
  const words = new Uint32Array(hierarchy.nodes.length * 12);
  const floats = new Float32Array(words.buffer);
  hierarchy.nodes.forEach((node, index) => {
    const offset = index * 12;
    floats.set(node.min, offset);
    words[offset + 3] = node.leftChild;
    floats.set(node.max, offset + 4);
    words[offset + 7] = node.rightChild;
    words[offset + 8] = node.firstPrimitive;
    words[offset + 9] = node.primitiveCount;
  });
  return words;
}
