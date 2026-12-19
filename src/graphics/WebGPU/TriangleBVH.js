const INVALID_INDEX = 0xffffffff;
const EPSILON = 1e-8;

function readVec3(values, offset) {
  return [values[offset], values[offset + 1], values[offset + 2]];
}

function surfaceArea(minimum, maximum) {
  const x = Math.max(0, maximum[0] - minimum[0]);
  const y = Math.max(0, maximum[1] - minimum[1]);
  const z = Math.max(0, maximum[2] - minimum[2]);
  return 2 * (x * y + y * z + z * x);
}

function mergeBounds(a, b) {
  return {
    min: [
      Math.min(a.min[0], b.min[0]),
      Math.min(a.min[1], b.min[1]),
      Math.min(a.min[2], b.min[2])
    ],
    max: [
      Math.max(a.max[0], b.max[0]),
      Math.max(a.max[1], b.max[1]),
      Math.max(a.max[2], b.max[2])
    ]
  };
}

function boundsForTriangles(triangles, indices) {
  const first = triangles[indices[0]];
  const bounds = { min: [...first.min], max: [...first.max] };
  for (let i = 1; i < indices.length; i += 1) {
    const triangle = triangles[indices[i]];
    for (let axis = 0; axis < 3; axis += 1) {
      bounds.min[axis] = Math.min(bounds.min[axis], triangle.min[axis]);
      bounds.max[axis] = Math.max(bounds.max[axis], triangle.max[axis]);
    }
  }
  return bounds;
}

function centroidBounds(triangles, indices) {
  const first = triangles[indices[0]].centroid;
  const bounds = { min: [...first], max: [...first] };
  for (let i = 1; i < indices.length; i += 1) {
    const point = triangles[indices[i]].centroid;
    for (let axis = 0; axis < 3; axis += 1) {
      bounds.min[axis] = Math.min(bounds.min[axis], point[axis]);
      bounds.max[axis] = Math.max(bounds.max[axis], point[axis]);
    }
  }
  return bounds;
}

function chooseSAHSplit(triangles, indices, bounds, binCount) {
  const centroids = centroidBounds(triangles, indices);
  const parentArea = surfaceArea(bounds.min, bounds.max);
  if (!(parentArea > 0)) return null;

  let best = null;
  for (let axis = 0; axis < 3; axis += 1) {
    const extent = centroids.max[axis] - centroids.min[axis];
    if (!(extent > EPSILON)) continue;

    const bins = Array.from({ length: binCount }, () => ({
      count: 0,
      bounds: null
    }));
    for (const triangleIndex of indices) {
      const triangle = triangles[triangleIndex];
      const normalized = (triangle.centroid[axis] - centroids.min[axis]) / extent;
      const binIndex = Math.min(binCount - 1, Math.floor(normalized * binCount));
      const bin = bins[binIndex];
      bin.count += 1;
      bin.bounds = bin.bounds ? mergeBounds(bin.bounds, triangle) : {
        min: [...triangle.min],
        max: [...triangle.max]
      };
    }

    const leftCounts = new Uint32Array(binCount);
    const rightCounts = new Uint32Array(binCount);
    const leftAreas = new Float64Array(binCount);
    const rightAreas = new Float64Array(binCount);
    let prefixBounds = null;
    let prefixCount = 0;
    for (let i = 0; i < binCount; i += 1) {
      const bin = bins[i];
      prefixCount += bin.count;
      if (bin.bounds) prefixBounds = prefixBounds ? mergeBounds(prefixBounds, bin.bounds) : bin.bounds;
      leftCounts[i] = prefixCount;
      leftAreas[i] = prefixBounds ? surfaceArea(prefixBounds.min, prefixBounds.max) : 0;
    }

    let suffixBounds = null;
    let suffixCount = 0;
    for (let i = binCount - 1; i >= 0; i -= 1) {
      const bin = bins[i];
      suffixCount += bin.count;
      if (bin.bounds) suffixBounds = suffixBounds ? mergeBounds(suffixBounds, bin.bounds) : bin.bounds;
      rightCounts[i] = suffixCount;
      rightAreas[i] = suffixBounds ? surfaceArea(suffixBounds.min, suffixBounds.max) : 0;
    }

    for (let split = 0; split < binCount - 1; split += 1) {
      const leftCount = leftCounts[split];
      const rightCount = rightCounts[split + 1];
      if (leftCount === 0 || rightCount === 0) continue;
      const cost = leftAreas[split] * leftCount + rightAreas[split + 1] * rightCount;
      if (!best || cost < best.cost) {
        best = {
          axis,
          split,
          centroidMinimum: centroids.min[axis],
          centroidExtent: extent,
          cost,
          leafCost: parentArea * indices.length
        };
      }
    }
  }

  if (!best || best.cost >= best.leafCost) return null;
  return best;
}

function makeTriangle(positions, indices, triangleIndex, attributes = {}) {
  const base = triangleIndex * 3;
  const vertexIndices = [
    indices[base],
    indices[base + 1],
    indices[base + 2]
  ];
  const vertices = vertexIndices.map((vertexIndex) => readVec3(positions, vertexIndex * 3));
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const vertex of vertices) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], vertex[axis]);
      max[axis] = Math.max(max[axis], vertex[axis]);
    }
  }
  return {
    vertices,
    min,
    max,
    centroid: [
      (vertices[0][0] + vertices[1][0] + vertices[2][0]) / 3,
      (vertices[0][1] + vertices[1][1] + vertices[2][1]) / 3,
      (vertices[0][2] + vertices[1][2] + vertices[2][2]) / 3
    ],
    originalIndex: triangleIndex,
    materialId: attributes.materialIds?.[triangleIndex] ?? 0,
    normals: attributes.normals
      ? vertexIndices.map(vertexIndex => readVec3(attributes.normals, vertexIndex * 3))
      : null,
    uvs: attributes.uvs
      ? vertexIndices.map(vertexIndex => [attributes.uvs[vertexIndex * 2], attributes.uvs[vertexIndex * 2 + 1]])
      : null
  };
}

function validateGeometry(positions, sourceIndices) {
  if (!(positions instanceof Float32Array || positions instanceof Float64Array) &&
      !Array.isArray(positions)) {
    throw new TypeError("BVH positions must be a Float32Array, Float64Array or numeric array.");
  }
  if (positions.length < 9 || positions.length % 3 !== 0) {
    throw new RangeError("BVH positions must contain at least three complete vec3 vertices.");
  }
  for (const value of positions) {
    if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
      throw new TypeError("BVH positions must be finite and representable as float32.");
    }
  }
  const vertexCount = positions.length / 3;
  let indices;
  if (sourceIndices === null || sourceIndices === undefined) {
    if (vertexCount % 3 !== 0) {
      throw new RangeError("Non-indexed BVH geometry must contain a multiple of three vertices.");
    }
    indices = Array.from({ length: vertexCount }, (_, index) => index);
  } else {
    if (!Array.isArray(sourceIndices) && !ArrayBuffer.isView(sourceIndices)) {
      throw new TypeError("BVH indices must be an array or typed array.");
    }
    if (sourceIndices.length < 3 || sourceIndices.length % 3 !== 0) {
      throw new RangeError("BVH indices must contain complete triangles.");
    }
    indices = Array.from(sourceIndices);
  }
  for (const index of indices) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= vertexCount) {
      throw new RangeError("BVH geometry index references a vertex outside the position buffer.");
    }
  }
  return indices;
}

export function buildTriangleBVH(positions, indices = null, {
  maxLeafTriangles = 4,
  binCount = 12,
  maxDepth = 48,
  normals = null,
  uvs = null,
  materialIds = null
} = {}) {
  if (!Number.isSafeInteger(maxLeafTriangles) || maxLeafTriangles < 1 || maxLeafTriangles > 64) {
    throw new RangeError("BVH maxLeafTriangles must be an integer in [1, 64].");
  }
  if (!Number.isSafeInteger(binCount) || binCount < 4 || binCount > 32) {
    throw new RangeError("BVH SAH binCount must be an integer in [4, 32].");
  }
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || maxDepth > 60) {
    throw new RangeError("BVH maxDepth must be an integer in [1, 60].");
  }

  const geometryIndices = validateGeometry(positions, indices);
  const triangleCount = geometryIndices.length / 3;
  const vertexCount = positions.length / 3;
  if (normals !== null && (!ArrayBuffer.isView(normals) && !Array.isArray(normals) ||
      normals.length !== vertexCount * 3 ||
      Array.from(normals).some(value => !Number.isFinite(value) || !Number.isFinite(Math.fround(value))))) {
    throw new TypeError("BVH normals must contain one finite float32 vec3 per vertex.");
  }
  if (uvs !== null && (!ArrayBuffer.isView(uvs) && !Array.isArray(uvs) ||
      uvs.length !== vertexCount * 2 ||
      Array.from(uvs).some(value => !Number.isFinite(value) || !Number.isFinite(Math.fround(value))))) {
    throw new TypeError("BVH UVs must contain one finite float32 vec2 per vertex.");
  }
  if (materialIds !== null && (!ArrayBuffer.isView(materialIds) && !Array.isArray(materialIds) ||
      materialIds.length !== triangleCount ||
      Array.from(materialIds).some(value => !Number.isSafeInteger(value) || value < 0 || value > 0xffffffff))) {
    throw new TypeError("BVH material IDs must contain one uint32 value per triangle.");
  }
  const attributes = { normals, uvs, materialIds };
  const triangles = Array.from({ length: triangleCount }, (_, index) =>
    makeTriangle(positions, geometryIndices, index, attributes)
  );
  const nodes = [];
  const orderedTriangles = [];
  let maximumDepth = 0;

  const buildNode = (triangleIndices, depth) => {
    maximumDepth = Math.max(maximumDepth, depth);
    const nodeIndex = nodes.length;
    nodes.push(null);
    const bounds = boundsForTriangles(triangles, triangleIndices);

    const makeLeaf = () => {
      const firstTriangle = orderedTriangles.length;
      for (const triangleIndex of triangleIndices) orderedTriangles.push(triangles[triangleIndex]);
      nodes[nodeIndex] = {
        min: bounds.min,
        max: bounds.max,
        leftChild: INVALID_INDEX,
        rightChild: INVALID_INDEX,
        firstTriangle,
        triangleCount: triangleIndices.length
      };
      return nodeIndex;
    };

    if (triangleIndices.length <= maxLeafTriangles || depth >= maxDepth) {
      return makeLeaf();
    }

    const split = chooseSAHSplit(triangles, triangleIndices, bounds, binCount);
    let leftIndices = [];
    let rightIndices = [];

    if (split) {
      for (const triangleIndex of triangleIndices) {
        const normalized = (triangles[triangleIndex].centroid[split.axis] - split.centroidMinimum) /
          split.centroidExtent;
        const binIndex = Math.min(binCount - 1, Math.floor(normalized * binCount));
        (binIndex <= split.split ? leftIndices : rightIndices).push(triangleIndex);
      }
    }

    if (leftIndices.length === 0 || rightIndices.length === 0) {
      const centroids = centroidBounds(triangles, triangleIndices);
      let axis = 0;
      if (centroids.max[1] - centroids.min[1] > centroids.max[axis] - centroids.min[axis]) axis = 1;
      if (centroids.max[2] - centroids.min[2] > centroids.max[axis] - centroids.min[axis]) axis = 2;
      const sorted = [...triangleIndices].sort((a, b) =>
        triangles[a].centroid[axis] - triangles[b].centroid[axis] ||
        triangles[a].originalIndex - triangles[b].originalIndex
      );
      const middle = Math.floor(sorted.length / 2);
      leftIndices = sorted.slice(0, middle);
      rightIndices = sorted.slice(middle);
    }

    if (leftIndices.length === 0 || rightIndices.length === 0) return makeLeaf();

    const leftChild = buildNode(leftIndices, depth + 1);
    const rightChild = buildNode(rightIndices, depth + 1);
    nodes[nodeIndex] = {
      min: bounds.min,
      max: bounds.max,
      leftChild,
      rightChild,
      firstTriangle: 0,
      triangleCount: 0
    };
    return nodeIndex;
  };

  buildNode(Array.from({ length: triangleCount }, (_, index) => index), 0);
  return Object.freeze({
    nodes: Object.freeze(nodes.map((node) => Object.freeze({
      ...node,
      min: Object.freeze([...node.min]),
      max: Object.freeze([...node.max])
    }))),
    triangles: Object.freeze(orderedTriangles.map((triangle) => Object.freeze({
      vertices: Object.freeze(triangle.vertices.map((vertex) => Object.freeze(vertex))),
      originalIndex: triangle.originalIndex,
      materialId: triangle.materialId,
      normals: triangle.normals ? Object.freeze(triangle.normals.map(vertex => Object.freeze([...vertex]))) : null,
      uvs: triangle.uvs ? Object.freeze(triangle.uvs.map(uv => Object.freeze([...uv]))) : null
    }))),
    triangleCount,
    maximumDepth,
    maxLeafTriangles,
    binCount
  });
}

export function packTriangleBVH(bvh) {
  if (!bvh || !Array.isArray(bvh.nodes) || !Array.isArray(bvh.triangles) ||
      bvh.nodes.length < 1 || bvh.triangles.length < 1) {
    throw new TypeError("packTriangleBVH requires a non-empty built TriangleBVH.");
  }
  if (bvh.nodes.length > 0xffffffff || bvh.triangles.length > 0xffffffff) {
    throw new RangeError("BVH node or triangle count exceeds uint32 addressing.");
  }

  const nodeWords = new Uint32Array(bvh.nodes.length * 12);
  const nodeFloats = new Float32Array(nodeWords.buffer);
  bvh.nodes.forEach((node, index) => {
    const offset = index * 12;
    nodeFloats.set(node.min, offset);
    nodeWords[offset + 3] = node.leftChild;
    nodeFloats.set(node.max, offset + 4);
    nodeWords[offset + 7] = node.rightChild;
    nodeWords[offset + 8] = node.firstTriangle;
    nodeWords[offset + 9] = node.triangleCount;
  });

  const triangleWords = new Uint32Array(bvh.triangles.length * 16);
  const triangleFloats = new Float32Array(triangleWords.buffer);
  bvh.triangles.forEach((triangle, index) => {
    const offset = index * 16;
    triangleFloats.set(triangle.vertices[0], offset);
    triangleFloats.set(triangle.vertices[1], offset + 4);
    triangleFloats.set(triangle.vertices[2], offset + 8);
    triangleWords[offset + 12] = triangle.originalIndex;
    triangleWords[offset + 13] = triangle.materialId ?? 0;
  });
  const attributeWords = new Uint32Array(bvh.triangles.length * 16);
  const attributeFloats = new Float32Array(attributeWords.buffer);
  bvh.triangles.forEach((triangle, index) => {
    const offset = index * 16;
    if (triangle.normals) {
      attributeFloats.set(triangle.normals[0], offset);
      attributeFloats.set(triangle.normals[1], offset + 3);
      attributeFloats.set(triangle.normals[2], offset + 6);
    }
    if (triangle.uvs) {
      attributeFloats.set(triangle.uvs[0], offset + 9);
      attributeFloats.set(triangle.uvs[1], offset + 11);
      attributeFloats.set(triangle.uvs[2], offset + 13);
    }
    attributeWords[offset + 15] =
      (triangle.normals ? 1 : 0) |
      (triangle.uvs ? 2 : 0);
  });

  return Object.freeze({
    nodeWords,
    triangleWords,
    nodeStrideBytes: 48,
    triangleStrideBytes: 64,
    attributeWords,
    attributeStrideBytes: 64,
    nodeCount: bvh.nodes.length,
    triangleCount: bvh.triangles.length,
    maximumDepth: bvh.maximumDepth
  });
}

function intersectAABB(origin, direction, bounds, tMin, tMax) {
  let near = tMin;
  let far = tMax;
  for (let axis = 0; axis < 3; axis += 1) {
    const component = direction[axis];
    if (Math.abs(component) <= 1e-20) {
      if (origin[axis] < bounds.min[axis] || origin[axis] > bounds.max[axis]) return false;
      continue;
    }
    const inverse = 1 / component;
    let first = (bounds.min[axis] - origin[axis]) * inverse;
    let second = (bounds.max[axis] - origin[axis]) * inverse;
    if (first > second) [first, second] = [second, first];
    near = Math.max(near, first);
    far = Math.min(far, second);
    if (far < near) return false;
  }
  return far >= tMin && near <= tMax;
}

function intersectTriangle(origin, direction, triangle, tMin, tMax) {
  const [v0, v1, v2] = triangle.vertices;
  const edge1 = [
    v1[0] - v0[0],
    v1[1] - v0[1],
    v1[2] - v0[2]
  ];
  const edge2 = [
    v2[0] - v0[0],
    v2[1] - v0[1],
    v2[2] - v0[2]
  ];
  const p = [
    direction[1] * edge2[2] - direction[2] * edge2[1],
    direction[2] * edge2[0] - direction[0] * edge2[2],
    direction[0] * edge2[1] - direction[1] * edge2[0]
  ];
  const determinant = edge1[0] * p[0] + edge1[1] * p[1] + edge1[2] * p[2];
  if (Math.abs(determinant) <= EPSILON) return null;
  const inverseDeterminant = 1 / determinant;
  const tVector = [
    origin[0] - v0[0],
    origin[1] - v0[1],
    origin[2] - v0[2]
  ];
  const u = (tVector[0] * p[0] + tVector[1] * p[1] + tVector[2] * p[2]) * inverseDeterminant;
  if (u < 0 || u > 1) return null;
  const q = [
    tVector[1] * edge1[2] - tVector[2] * edge1[1],
    tVector[2] * edge1[0] - tVector[0] * edge1[2],
    tVector[0] * edge1[1] - tVector[1] * edge1[0]
  ];
  const v = (direction[0] * q[0] + direction[1] * q[1] + direction[2] * q[2]) * inverseDeterminant;
  if (v < 0 || u + v > 1) return null;
  const distance = (edge2[0] * q[0] + edge2[1] * q[1] + edge2[2] * q[2]) * inverseDeterminant;
  if (distance < tMin || distance > tMax) return null;

  const normal = [
    edge1[1] * edge2[2] - edge1[2] * edge2[1],
    edge1[2] * edge2[0] - edge1[0] * edge2[2],
    edge1[0] * edge2[1] - edge1[1] * edge2[0]
  ];
  const normalLength = Math.hypot(...normal);
  if (normalLength > EPSILON) {
    normal[0] /= normalLength;
    normal[1] /= normalLength;
    normal[2] /= normalLength;
  }
  const weights = [1 - u - v, u, v];
  const shadingNormal = triangle.normals
    ? [0, 1, 2].map(axis => triangle.normals.reduce((sum, vertex, index) => sum + vertex[axis] * weights[index], 0))
    : normal;
  const shadingLength = Math.hypot(...shadingNormal);
  if (shadingLength > EPSILON) {
    shadingNormal[0] /= shadingLength;
    shadingNormal[1] /= shadingLength;
    shadingNormal[2] /= shadingLength;
  }
  const uv = triangle.uvs
    ? [0, 1].map(axis => triangle.uvs.reduce((sum, vertex, index) => sum + vertex[axis] * weights[index], 0))
    : null;
  return { distance, barycentrics: [u, v], normal, shadingNormal, uv, materialId: triangle.materialId ?? 0 };
}

export function intersectRayTriangleBVH(bvh, ray, {
  tMin = 1e-4,
  tMax = Infinity
} = {}) {
  if (!bvh || !Array.isArray(bvh.nodes) || !Array.isArray(bvh.triangles) ||
      bvh.nodes.length === 0) {
    throw new TypeError("A built TriangleBVH is required.");
  }
  if (!ray || !Array.isArray(ray.origin) || ray.origin.length !== 3 ||
      !Array.isArray(ray.direction) || ray.direction.length !== 3 ||
      [...ray.origin, ...ray.direction].some((value) => !Number.isFinite(value))) {
    throw new TypeError("Ray origin and direction must be finite vec3 arrays.");
  }
  if (Math.hypot(...ray.direction) <= EPSILON) throw new RangeError("Ray direction cannot be zero.");
  if (!Number.isFinite(tMin) || tMin < 0 || !(tMax > tMin)) {
    throw new RangeError("Ray interval requires finite tMin >= 0 and tMax > tMin.");
  }

  const stack = [0];
  let closestDistance = tMax;
  let closestHit = null;

  while (stack.length) {
    const nodeIndex = stack.pop();
    const node = bvh.nodes[nodeIndex];
    if (!node || !intersectAABB(ray.origin, ray.direction, node, tMin, closestDistance)) continue;

    if (node.triangleCount > 0) {
      for (let localIndex = 0; localIndex < node.triangleCount; localIndex += 1) {
        const triangle = bvh.triangles[node.firstTriangle + localIndex];
        if (!triangle) continue;
        const hit = intersectTriangle(ray.origin, ray.direction, triangle, tMin, closestDistance);
        if (hit) {
          closestDistance = hit.distance;
          closestHit = {
            ...hit,
            triangleIndex: triangle.originalIndex,
            materialId: hit.materialId,
            shadingNormal: hit.shadingNormal,
            uv: hit.uv
          };
        }
      }
    } else {
      if (node.rightChild !== INVALID_INDEX) stack.push(node.rightChild);
      if (node.leftChild !== INVALID_INDEX) stack.push(node.leftChild);
    }
  }
  return closestHit;
}


export function packBVHRays(rays) {
  if (!Array.isArray(rays) || rays.length < 1) {
    throw new TypeError("BVH rays must be a non-empty array.");
  }
  const packed = new Float32Array(rays.length * 8);
  rays.forEach((ray, index) => {
    if (!ray || !Array.isArray(ray.origin) || ray.origin.length !== 3 ||
        !Array.isArray(ray.direction) || ray.direction.length !== 3 ||
        [...ray.origin, ...ray.direction].some((value) => !Number.isFinite(value) ||
          !Number.isFinite(Math.fround(value)))) {
      throw new TypeError("BVH ray origin and direction must be finite float32 vec3 arrays.");
    }
    if (Math.hypot(...ray.direction) <= EPSILON) {
      throw new RangeError("BVH ray direction cannot be zero.");
    }
    const tMin = ray.tMin ?? 1e-4;
    const tMax = ray.tMax ?? 1e30;
    if (!Number.isFinite(tMin) || tMin < 0 || !Number.isFinite(tMax) || tMax <= tMin ||
        !Number.isFinite(Math.fround(tMax))) {
      throw new RangeError("BVH ray interval must be finite with 0 <= tMin < tMax.");
    }
    const offset = index * 8;
    packed.set(ray.origin, offset);
    packed[offset + 3] = tMin;
    packed.set(ray.direction, offset + 4);
    packed[offset + 7] = tMax;
  });
  return packed;
}
