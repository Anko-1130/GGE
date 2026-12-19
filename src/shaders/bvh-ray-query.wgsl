struct BVHNode {
  boundsMin: vec3<f32>,
  leftChild: u32,
  boundsMax: vec3<f32>,
  rightChild: u32,
  firstTriangle: u32,
  triangleCount: u32,
  padding0: u32,
  padding1: u32,
};

struct BVHTriangle {
  v0: vec3<f32>,
  padding0: f32,
  v1: vec3<f32>,
  padding1: f32,
  v2: vec3<f32>,
  padding2: f32,
  originalTriangleIndex: u32,
  padding3: u32,
};

struct Ray {
  origin: vec3<f32>,
  tMin: f32,
  direction: vec3<f32>,
  tMax: f32,
};

struct Hit {
  distance: f32,
  triangleIndex: u32,
  barycentrics: vec2<f32>,
  status: u32,
  padding0: u32,
  padding1: u32,
  padding2: u32,
};

struct Parameters {
  rayCount: u32,
  nodeCount: u32,
  triangleCount: u32,
  stackCapacity: u32,
};

@group(0) @binding(0) var<storage, read> nodes: array<BVHNode>;
@group(0) @binding(1) var<storage, read> triangles: array<BVHTriangle>;
@group(0) @binding(2) var<storage, read> rays: array<Ray>;
@group(0) @binding(3) var<storage, read_write> hits: array<Hit>;
@group(0) @binding(4) var<uniform> parameters: Parameters;

const INVALID_INDEX: u32 = 0xffffffffu;
const STATUS_MISS: u32 = 0u;
const STATUS_HIT: u32 = 1u;
const STATUS_STACK_OVERFLOW: u32 = 2u;
const EPSILON: f32 = 1e-8;

fn intersectBounds(ray: Ray, node: BVHNode, closestDistance: f32) -> bool {
  var nearDistance = ray.tMin;
  var farDistance = min(ray.tMax, closestDistance);
  for (var axis = 0u; axis < 3u; axis += 1u) {
    let origin = ray.origin[axis];
    let direction = ray.direction[axis];
    let minimum = node.boundsMin[axis];
    let maximum = node.boundsMax[axis];
    if (abs(direction) <= 1e-20) {
      if (origin < minimum || origin > maximum) {
        return false;
      }
    } else {
      let inverseDirection = 1.0 / direction;
      var first = (minimum - origin) * inverseDirection;
      var second = (maximum - origin) * inverseDirection;
      if (first > second) {
        let temporary = first;
        first = second;
        second = temporary;
      }
      nearDistance = max(nearDistance, first);
      farDistance = min(farDistance, second);
      if (farDistance < nearDistance) {
        return false;
      }
    }
  }
  return farDistance >= ray.tMin && nearDistance <= closestDistance;
}

fn intersectTriangle(ray: Ray, triangle: BVHTriangle, closestDistance: f32) -> vec3<f32> {
  let edge1 = triangle.v1 - triangle.v0;
  let edge2 = triangle.v2 - triangle.v0;
  let p = cross(ray.direction, edge2);
  let determinant = dot(edge1, p);
  if (abs(determinant) <= EPSILON) {
    return vec3<f32>(-1.0, 0.0, 0.0);
  }
  let inverseDeterminant = 1.0 / determinant;
  let offset = ray.origin - triangle.v0;
  let u = dot(offset, p) * inverseDeterminant;
  if (u < 0.0 || u > 1.0) {
    return vec3<f32>(-1.0, 0.0, 0.0);
  }
  let q = cross(offset, edge1);
  let v = dot(ray.direction, q) * inverseDeterminant;
  if (v < 0.0 || u + v > 1.0) {
    return vec3<f32>(-1.0, 0.0, 0.0);
  }
  let distance = dot(edge2, q) * inverseDeterminant;
  if (distance < ray.tMin || distance > closestDistance || distance > ray.tMax) {
    return vec3<f32>(-1.0, 0.0, 0.0);
  }
  return vec3<f32>(distance, u, v);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let rayIndex = invocation.x;
  if (rayIndex >= parameters.rayCount) {
    return;
  }
  let ray = rays[rayIndex];
  var stack: array<u32, 64>;
  var stackSize = 1u;
  stack[0] = 0u;
  var closestDistance = ray.tMax;
  var closestTriangle = INVALID_INDEX;
  var closestBarycentrics = vec2<f32>(0.0);
  var overflowed = false;

  while (stackSize > 0u) {
    stackSize -= 1u;
    let nodeIndex = stack[stackSize];
    if (nodeIndex >= parameters.nodeCount) {
      continue;
    }
    let node = nodes[nodeIndex];
    if (!intersectBounds(ray, node, closestDistance)) {
      continue;
    }

    if (node.triangleCount > 0u) {
      for (var offset = 0u; offset < node.triangleCount; offset += 1u) {
        let triangleIndex = node.firstTriangle + offset;
        if (triangleIndex >= parameters.triangleCount) {
          continue;
        }
        let candidate = intersectTriangle(ray, triangles[triangleIndex], closestDistance);
        if (candidate.x >= 0.0) {
          closestDistance = candidate.x;
          closestTriangle = triangles[triangleIndex].originalTriangleIndex;
          closestBarycentrics = candidate.yz;
        }
      }
    } else {
      if (node.leftChild != INVALID_INDEX && node.rightChild != INVALID_INDEX) {
        if (stackSize + 2u <= parameters.stackCapacity) {
          stack[stackSize] = node.leftChild;
          stack[stackSize + 1u] = node.rightChild;
          stackSize += 2u;
        } else {
          overflowed = true;
        }
      }
    }
  }

  var status = STATUS_MISS;
  if (closestTriangle != INVALID_INDEX) {
    status = STATUS_HIT;
  }
  if (overflowed) {
    status = STATUS_STACK_OVERFLOW;
  }
  hits[rayIndex] = Hit(
    closestDistance,
    closestTriangle,
    closestBarycentrics,
    status,
    0u,
    0u,
    0u
  );
}
