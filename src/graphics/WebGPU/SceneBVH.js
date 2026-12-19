import { intersectRayTriangleBVH, packTriangleBVH } from "./TriangleBVH.js";

const INVALID_INDEX = 0xffffffff;

function matrixElements(value) {
  const source = value?.elements ?? value;
  if ((!Array.isArray(source) && !ArrayBuffer.isView(source)) ||
      source.length !== 16 || Array.from(source).some(component => !Number.isFinite(component))) {
    throw new TypeError("Scene BVH transforms must be finite column-major mat4 values.");
  }
  const result = Array.from(source);
  if (Math.abs(result[3]) > 1e-7 || Math.abs(result[7]) > 1e-7 ||
      Math.abs(result[11]) > 1e-7 || Math.abs(result[15] - 1) > 1e-7) {
    throw new RangeError("Scene BVH instance transforms must be affine.");
  }
  return result;
}

function invertAffine(matrix) {
  const rows = Array.from({ length: 4 }, (_, row) => [
    matrix[row], matrix[4 + row], matrix[8 + row], matrix[12 + row],
    Number(row === 0), Number(row === 1), Number(row === 2), Number(row === 3)
  ]);
  for (let column = 0; column < 4; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 4; row += 1) {
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
    }
    if (Math.abs(rows[pivot][column]) <= 1e-12) {
      throw new RangeError("Scene BVH instance matrix must be invertible.");
    }
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    const divisor = rows[column][column];
    for (let item = 0; item < 8; item += 1) rows[column][item] /= divisor;
    for (let row = 0; row < 4; row += 1) {
      if (row === column) continue;
      const factor = rows[row][column];
      for (let item = 0; item < 8; item += 1) rows[row][item] -= factor * rows[column][item];
    }
  }
  const inverseRows = rows.map(row => row.slice(4));
  return Array.from({ length: 16 }, (_, index) => inverseRows[index % 4][Math.floor(index / 4)]);
}

function transformPoint(matrix, point) {
  return [
    matrix[0] * point[0] + matrix[4] * point[1] + matrix[8] * point[2] + matrix[12],
    matrix[1] * point[0] + matrix[5] * point[1] + matrix[9] * point[2] + matrix[13],
    matrix[2] * point[0] + matrix[6] * point[1] + matrix[10] * point[2] + matrix[14]
  ];
}

function transformDirection(matrix, direction) {
  return [
    matrix[0] * direction[0] + matrix[4] * direction[1] + matrix[8] * direction[2],
    matrix[1] * direction[0] + matrix[5] * direction[1] + matrix[9] * direction[2],
    matrix[2] * direction[0] + matrix[6] * direction[1] + matrix[10] * direction[2]
  ];
}

function transformNormalFromInverse(inverse, normal) {
  const value = [
    inverse[0] * normal[0] + inverse[1] * normal[1] + inverse[2] * normal[2],
    inverse[4] * normal[0] + inverse[5] * normal[1] + inverse[6] * normal[2],
    inverse[8] * normal[0] + inverse[9] * normal[1] + inverse[10] * normal[2]
  ];
  const length = Math.hypot(...value);
  return length > 1e-12 ? value.map(component => component / length) : [0, 1, 0];
}

function transformedBounds(localBounds, matrix) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner += 1) {
    const point = [0, 1, 2].map(axis =>
      (corner & (1 << axis)) ? localBounds.max[axis] : localBounds.min[axis]
    );
    const world = transformPoint(matrix, point);
    for (let axis = 0; axis < 3; axis += 1) {
      minimum[axis] = Math.min(minimum[axis], world[axis]);
      maximum[axis] = Math.max(maximum[axis], world[axis]);
    }
  }
  return { min: minimum, max: maximum };
}

function mergeBounds(a, b) {
  return {
    min: a.min.map((value, axis) => Math.min(value, b.min[axis])),
    max: a.max.map((value, axis) => Math.max(value, b.max[axis]))
  };
}

function buildTLAS(instances, maxLeafInstances) {
  const nodes = [];
  const orderedInstanceIndices = [];
  const build = (indices, depth) => {
    const nodeIndex = nodes.length;
    nodes.push(null);
    const bounds = indices.slice(1).reduce(
      (result, index) => mergeBounds(result, instances[index].worldBounds),
      { min: [...instances[indices[0]].worldBounds.min], max: [...instances[indices[0]].worldBounds.max] }
    );
    if (indices.length <= maxLeafInstances || depth >= 60) {
      const firstInstance = orderedInstanceIndices.length;
      orderedInstanceIndices.push(...indices);
      nodes[nodeIndex] = {
        min: bounds.min, max: bounds.max,
        leftChild: INVALID_INDEX, rightChild: INVALID_INDEX,
        firstInstance, instanceCount: indices.length
      };
      return nodeIndex;
    }
    const centerMin = [Infinity, Infinity, Infinity];
    const centerMax = [-Infinity, -Infinity, -Infinity];
    const centers = new Map();
    for (const index of indices) {
      const center = instances[index].worldBounds.min.map((value, axis) =>
        (value + instances[index].worldBounds.max[axis]) * 0.5
      );
      centers.set(index, center);
      for (let axis = 0; axis < 3; axis += 1) {
        centerMin[axis] = Math.min(centerMin[axis], center[axis]);
        centerMax[axis] = Math.max(centerMax[axis], center[axis]);
      }
    }
    let axis = 0;
    if (centerMax[1] - centerMin[1] > centerMax[axis] - centerMin[axis]) axis = 1;
    if (centerMax[2] - centerMin[2] > centerMax[axis] - centerMin[axis]) axis = 2;
    const sorted = [...indices].sort((a, b) =>
      centers.get(a)[axis] - centers.get(b)[axis] || a - b
    );
    const middle = Math.floor(sorted.length / 2);
    const leftChild = build(sorted.slice(0, middle), depth + 1);
    const rightChild = build(sorted.slice(middle), depth + 1);
    nodes[nodeIndex] = {
      min: bounds.min, max: bounds.max,
      leftChild, rightChild, firstInstance: 0, instanceCount: 0
    };
    return nodeIndex;
  };
  build(Array.from({ length: instances.length }, (_, index) => index), 0);
  return Object.freeze({
    nodes: Object.freeze(nodes.map(node => Object.freeze({
      ...node, min: Object.freeze([...node.min]), max: Object.freeze([...node.max])
    }))),
    orderedInstanceIndices: Object.freeze(orderedInstanceIndices)
  });
}

function rayIntersectsBounds(origin, direction, bounds, tMin, tMax) {
  let near = tMin;
  let far = tMax;
  for (let axis = 0; axis < 3; axis += 1) {
    if (Math.abs(direction[axis]) < 1e-20) {
      if (origin[axis] < bounds.min[axis] || origin[axis] > bounds.max[axis]) return false;
      continue;
    }
    const inverse = 1 / direction[axis];
    let first = (bounds.min[axis] - origin[axis]) * inverse;
    let second = (bounds.max[axis] - origin[axis]) * inverse;
    if (first > second) [first, second] = [second, first];
    near = Math.max(near, first);
    far = Math.min(far, second);
    if (far < near) return false;
  }
  return true;
}

/**
 * Builds a scene-level TLAS over transformed mesh BLASes. Mesh BLAS nodes stay
 * local-space; per-instance inverse transforms preserve ray parameter t under
 * non-uniform scale and avoid duplicating per-mesh CPU traversal structures.
 */
export function buildSceneBVH(sourceInstances, { maxLeafInstances = 4 } = {}) {
  if (!Array.isArray(sourceInstances) || sourceInstances.length < 1) {
    throw new TypeError("Scene BVH requires at least one mesh instance.");
  }
  if (!Number.isSafeInteger(maxLeafInstances) || maxLeafInstances < 1 || maxLeafInstances > 32) {
    throw new RangeError("Scene BVH maximum instances per leaf must be in [1, 32].");
  }
  const instances = sourceInstances.map((source, index) => {
    if (!source?.bvh?.nodes?.length || !source.bvh?.triangles?.length) {
      throw new TypeError("Scene BVH instance " + index + " requires a built mesh TriangleBVH.");
    }
    const localToWorld = matrixElements(source.matrixWorld ?? source.transform ?? [
      1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1
    ]);
    const worldToLocal = invertAffine(localToWorld);
    const materialBase = source.materialBase ?? 0;
    if (!Number.isSafeInteger(materialBase) || materialBase < 0 || materialBase > 0xffffffff) {
      throw new RangeError("Scene BVH materialBase must be a uint32.");
    }
    return Object.freeze({
      index,
      bvh: source.bvh,
      localToWorld: Object.freeze(localToWorld),
      worldToLocal: Object.freeze(worldToLocal),
      worldBounds: Object.freeze(transformedBounds(source.bvh.nodes[0], localToWorld)),
      materialBase
    });
  });
  const tlas = buildTLAS(instances, maxLeafInstances);
  return Object.freeze({ instances: Object.freeze(instances), tlas });
}

export function intersectRaySceneBVH(scene, ray, { tMin = 1e-4, tMax = 1e30 } = {}) {
  if (!scene?.tlas?.nodes?.length || !Array.isArray(scene.instances)) {
    throw new TypeError("A built scene TLAS is required.");
  }
  if (!ray || !Array.isArray(ray.origin) || ray.origin.length !== 3 ||
      !Array.isArray(ray.direction) || ray.direction.length !== 3 ||
      [...ray.origin, ...ray.direction].some(value => !Number.isFinite(value))) {
    throw new TypeError("Scene BVH ray must contain finite vec3 origin and direction arrays.");
  }
  if (Math.hypot(...ray.direction) <= 1e-12 ||
      !Number.isFinite(tMin) || tMin < 0 || !Number.isFinite(tMax) || tMax <= tMin) {
    throw new RangeError("Scene BVH ray interval or direction is invalid.");
  }
  const stack = [0];
  let closest = tMax;
  let result = null;
  while (stack.length) {
    const node = scene.tlas.nodes[stack.pop()];
    if (!node || !rayIntersectsBounds(ray.origin, ray.direction, node, tMin, closest)) continue;
    if (node.instanceCount > 0) {
      for (let offset = 0; offset < node.instanceCount; offset += 1) {
        const instanceIndex = scene.tlas.orderedInstanceIndices[node.firstInstance + offset];
        const instance = scene.instances[instanceIndex];
        const localRay = {
          origin: transformPoint(instance.worldToLocal, ray.origin),
          direction: transformDirection(instance.worldToLocal, ray.direction)
        };
        const hit = intersectRayTriangleBVH(instance.bvh, localRay, { tMin, tMax: closest });
        if (!hit) continue;
        closest = hit.distance;
        const worldNormal = transformNormalFromInverse(instance.worldToLocal, hit.shadingNormal ?? hit.normal);
        const worldGeometricNormal = transformNormalFromInverse(instance.worldToLocal, hit.normal);
        const worldPoint = [
          ray.origin[0] + ray.direction[0] * hit.distance,
          ray.origin[1] + ray.direction[1] * hit.distance,
          ray.origin[2] + ray.direction[2] * hit.distance
        ];
        result = Object.freeze({
          ...hit,
          distance: hit.distance,
          position: Object.freeze(worldPoint),
          normal: Object.freeze(worldGeometricNormal),
          shadingNormal: Object.freeze(worldNormal),
          materialId: instance.materialBase + (hit.materialId ?? 0),
          instanceIndex,
          triangleIndex: hit.triangleIndex
        });
      }
    } else {
      if (node.rightChild !== INVALID_INDEX) stack.push(node.rightChild);
      if (node.leftChild !== INVALID_INDEX) stack.push(node.leftChild);
    }
  }
  return result;
}

export function packSceneBVH(scene) {
  if (!scene?.tlas?.nodes?.length || !Array.isArray(scene.instances) || scene.instances.length < 1) {
    throw new TypeError("packSceneBVH requires a built scene TLAS.");
  }
  const meshNodes = [];
  const meshTriangles = [];
  const meshAttributes = [];
  const instanceWords = new Uint32Array(scene.instances.length * 36);
  const instanceFloats = new Float32Array(instanceWords.buffer);
  const instanceIndexBySource = scene.instances.map((instance, index) => {
    const packed = packTriangleBVH(instance.bvh);
    const nodeBase = meshNodes.length / 12;
    const triangleBase = meshTriangles.length / 16;
    for (let nodeIndex = 0; nodeIndex < packed.nodeCount; nodeIndex += 1) {
      const record = packed.nodeWords.slice(nodeIndex * 12, nodeIndex * 12 + 12);
      const adjusted = new Uint32Array(record);
      if (adjusted[3] !== INVALID_INDEX) adjusted[3] += nodeBase;
      if (adjusted[7] !== INVALID_INDEX) adjusted[7] += nodeBase;
      adjusted[8] += triangleBase;
      meshNodes.push(...adjusted);
    }
    for (const word of packed.triangleWords) meshTriangles.push(word);
    for (const word of packed.attributeWords) meshAttributes.push(word);
    const wordOffset = index * 36;
    instanceFloats.set(instance.worldToLocal, wordOffset);
    instanceFloats.set(instance.localToWorld, wordOffset + 16);
    instanceWords[wordOffset + 32] = nodeBase;
    instanceWords[wordOffset + 33] = packed.nodeCount;
    instanceWords[wordOffset + 34] = instance.materialBase;
    instanceWords[wordOffset + 35] = index;
    return index;
  });
  const tlasWords = new Uint32Array(scene.tlas.nodes.length * 12);
  const tlasFloats = new Float32Array(tlasWords.buffer);
  scene.tlas.nodes.forEach((node, index) => {
    const offset = index * 12;
    tlasFloats.set(node.min, offset);
    tlasWords[offset + 3] = node.leftChild;
    tlasFloats.set(node.max, offset + 4);
    tlasWords[offset + 7] = node.rightChild;
    tlasWords[offset + 8] = node.firstInstance;
    tlasWords[offset + 9] = node.instanceCount;
  });
  return Object.freeze({
    tlasNodeWords: tlasWords,
    blasNodeWords: new Uint32Array(meshNodes),
    triangleWords: new Uint32Array(meshTriangles),
    attributeWords: new Uint32Array(meshAttributes),
    instanceWords,
    instanceIndices: new Uint32Array(scene.tlas.orderedInstanceIndices.map(index => instanceIndexBySource[index])),
    tlasNodeCount: scene.tlas.nodes.length,
    blasNodeCount: meshNodes.length / 12,
    triangleCount: meshTriangles.length / 16,
    instanceCount: scene.instances.length,
    tlasNodeStrideBytes: 48,
    blasNodeStrideBytes: 48,
    triangleStrideBytes: 64,
    attributeStrideBytes: 64,
    instanceStrideBytes: 144
  });
}


/**
 * Uploads a packed immutable scene TLAS/BLAS to storage buffers. The returned
 * object is accepted directly by SceneBVHRayQueryPass and PathTracingPass.
 */
export function uploadSceneBVH(device, scene, { label = "GGE Scene BVH" } = {}) {
  if (!device || typeof device.createBuffer !== "function" || !device.queue?.writeBuffer) {
    throw new TypeError("uploadSceneBVH requires an initialized GPUDevice.");
  }
  const packed = packSceneBVH(scene);
  const entries = [
    ["tlasNodeBuffer", packed.tlasNodeWords, "TLAS Nodes"],
    ["blasNodeBuffer", packed.blasNodeWords, "BLAS Nodes"],
    ["triangleBuffer", packed.triangleWords, "Triangles"],
    ["attributeBuffer", packed.attributeWords, "Triangle Attributes"],
    ["instanceBuffer", packed.instanceWords, "Instances"],
    ["instanceIndexBuffer", packed.instanceIndices, "Instance Indices"]
  ];
  const buffers = {};
  try {
    for (const [key, data, name] of entries) {
      if (!(data instanceof Uint32Array) || data.byteLength < 4 ||
          data.byteLength > device.limits.maxStorageBufferBindingSize ||
          data.byteLength > device.limits.maxBufferSize) {
        throw new RangeError(label + " " + name + " exceed WebGPU storage-buffer limits.");
      }
      const buffer = device.createBuffer({
        label: label + " " + name,
        size: data.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
      });
      buffers[key] = buffer;
      device.queue.writeBuffer(buffer, 0, data);
    }
  } catch (error) {
    for (const buffer of Object.values(buffers)) buffer.destroy();
    throw error;
  }
  let disposed = false;
  return Object.freeze({
    ...buffers,
    tlasNodeCount: packed.tlasNodeCount,
    blasNodeCount: packed.blasNodeCount,
    triangleCount: packed.triangleCount,
    instanceCount: packed.instanceCount,
    instanceIndexCount: packed.instanceIndexCount,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const buffer of Object.values(buffers)) buffer.destroy();
    }
  });
}
