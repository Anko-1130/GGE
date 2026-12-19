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
  materialId: u32,
  padding3: u32,
  padding4: u32,
};

struct Instance {
  worldToLocal: mat4x4<f32>,
  localToWorld: mat4x4<f32>,
  nodeBase: u32,
  nodeCount: u32,
  materialBase: u32,
  instanceId: u32,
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
  materialId: u32,
  instanceIndex: u32,
  barycentrics: vec2<f32>,
  status: u32,
  padding0: u32,
  normal: vec3<f32>,
  padding1: f32,
  uv: vec2<f32>,
  padding2: vec2<f32>,
};

struct Parameters {
  rayCount: u32,
  tlasNodeCount: u32,
  blasNodeCount: u32,
  triangleCount: u32,
  instanceCount: u32,
  instanceIndexCount: u32,
  stackCapacity: u32,
  padding: u32,
};

@group(0) @binding(0) var<storage, read> tlasNodes: array<BVHNode>;
@group(0) @binding(1) var<storage, read> blasNodes: array<BVHNode>;
@group(0) @binding(2) var<storage, read> triangles: array<BVHTriangle>;
@group(0) @binding(3) var<storage, read> triangleAttributes: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> instances: array<Instance>;
@group(0) @binding(5) var<storage, read> instanceIndices: array<u32>;
@group(0) @binding(6) var<storage, read> rays: array<Ray>;
@group(0) @binding(7) var<storage, read_write> hits: array<Hit>;
@group(0) @binding(8) var<uniform> parameters: Parameters;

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
      if (origin < minimum || origin > maximum) return false;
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
      if (farDistance < nearDistance) return false;
    }
  }
  return farDistance >= ray.tMin && nearDistance <= closestDistance;
}

fn intersectTriangle(ray: Ray, triangle: BVHTriangle, closestDistance: f32) -> vec3<f32> {
  let edge1 = triangle.v1 - triangle.v0;
  let edge2 = triangle.v2 - triangle.v0;
  let p = cross(ray.direction, edge2);
  let determinant = dot(edge1, p);
  if (abs(determinant) <= EPSILON) return vec3<f32>(-1.0, 0.0, 0.0);
  let inverseDeterminant = 1.0 / determinant;
  let offset = ray.origin - triangle.v0;
  let u = dot(offset, p) * inverseDeterminant;
  if (u < 0.0 || u > 1.0) return vec3<f32>(-1.0, 0.0, 0.0);
  let q = cross(offset, edge1);
  let v = dot(ray.direction, q) * inverseDeterminant;
  if (v < 0.0 || u + v > 1.0) return vec3<f32>(-1.0, 0.0, 0.0);
  let distance = dot(edge2, q) * inverseDeterminant;
  if (distance < ray.tMin || distance > closestDistance || distance > ray.tMax) {
    return vec3<f32>(-1.0, 0.0, 0.0);
  }
  return vec3<f32>(distance, u, v);
}

fn loadTriangleAttributes(triangleIndex: u32, barycentrics: vec2<f32>, triangle: BVHTriangle,
                          worldToLocal: mat4x4<f32>) -> vec3<f32> {
  let a0 = triangleAttributes[triangleIndex * 4u];
  let a1 = triangleAttributes[triangleIndex * 4u + 1u];
  let a2 = triangleAttributes[triangleIndex * 4u + 2u];
  let a3 = triangleAttributes[triangleIndex * 4u + 3u];
  let flags = bitcast<u32>(a3.w);
  let u = barycentrics.x;
  let v = barycentrics.y;
  let weights = vec3<f32>(1.0 - u - v, u, v);
  let geometricNormal = normalize(cross(triangle.v1 - triangle.v0, triangle.v2 - triangle.v0));
  var localNormal = geometricNormal;
  if ((flags & 1u) != 0u) {
    let n0 = a0.xyz;
    let n1 = vec3<f32>(a0.w, a1.x, a1.y);
    let n2 = vec3<f32>(a1.z, a1.w, a2.x);
    localNormal = normalize(n0 * weights.x + n1 * weights.y + n2 * weights.z);
  }
  return normalize((transpose(worldToLocal) * vec4<f32>(localNormal, 0.0)).xyz);
}

fn loadTriangleUV(triangleIndex: u32, barycentrics: vec2<f32>) -> vec2<f32> {
  let a2 = triangleAttributes[triangleIndex * 4u + 2u];
  let a3 = triangleAttributes[triangleIndex * 4u + 3u];
  let uv0 = a2.yz;
  let uv1 = vec2<f32>(a2.w, a3.x);
  let uv2 = a3.yz;
  let weights = vec3<f32>(1.0 - barycentrics.x - barycentrics.y, barycentrics.x, barycentrics.y);
  return uv0 * weights.x + uv1 * weights.y + uv2 * weights.z;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let rayIndex = invocation.x;
  if (rayIndex >= parameters.rayCount) return;
  let worldRay = rays[rayIndex];
  if (length(worldRay.direction) <= EPSILON) {
    hits[rayIndex] = Hit(worldRay.tMax, INVALID_INDEX, 0u, INVALID_INDEX,
      vec2<f32>(0.0), STATUS_MISS, 0u, vec3<f32>(0.0), 0.0, vec2<f32>(0.0), vec2<f32>(0.0));
    return;
  }

  var closestDistance = worldRay.tMax;
  var closestTriangle = INVALID_INDEX;
  var closestMaterial = 0u;
  var closestInstance = INVALID_INDEX;
  var closestBarycentrics = vec2<f32>(0.0);
  var closestNormal = vec3<f32>(0.0);
  var closestUV = vec2<f32>(0.0);
  var stackOverflow = false;
  var tlasStack: array<u32, 64>;
  var tlasStackSize = 1u;
  tlasStack[0] = 0u;

  while (tlasStackSize > 0u) {
    tlasStackSize -= 1u;
    let tlasIndex = tlasStack[tlasStackSize];
    if (tlasIndex >= parameters.tlasNodeCount) continue;
    let tlasNode = tlasNodes[tlasIndex];
    if (!intersectBounds(worldRay, tlasNode, closestDistance)) continue;

    if (tlasNode.triangleCount > 0u) {
      for (var instanceOffset = 0u; instanceOffset < tlasNode.triangleCount; instanceOffset += 1u) {
        let instanceIndexOffset = tlasNode.firstTriangle + instanceOffset;
        if (instanceIndexOffset >= parameters.instanceIndexCount) continue;
        let instanceIndex = instanceIndices[instanceIndexOffset];
        if (instanceIndex >= parameters.instanceCount) continue;
        let instance = instances[instanceIndex];
        let localRay = Ray(
          (instance.worldToLocal * vec4<f32>(worldRay.origin, 1.0)).xyz,
          worldRay.tMin,
          (instance.worldToLocal * vec4<f32>(worldRay.direction, 0.0)).xyz,
          closestDistance
        );
        var blasStack: array<u32, 64>;
        var blasStackSize = 1u;
        blasStack[0] = instance.nodeBase;
        while (blasStackSize > 0u) {
          blasStackSize -= 1u;
          let blasIndex = blasStack[blasStackSize];
          if (blasIndex >= parameters.blasNodeCount) continue;
          let blasNode = blasNodes[blasIndex];
          if (!intersectBounds(localRay, blasNode, closestDistance)) continue;
          if (blasNode.triangleCount > 0u) {
            for (var triangleOffset = 0u; triangleOffset < blasNode.triangleCount; triangleOffset += 1u) {
              let triangleIndex = blasNode.firstTriangle + triangleOffset;
              if (triangleIndex >= parameters.triangleCount) continue;
              let triangle = triangles[triangleIndex];
              let candidate = intersectTriangle(localRay, triangle, closestDistance);
              if (candidate.x >= 0.0) {
                closestDistance = candidate.x;
                closestTriangle = triangle.originalTriangleIndex;
                closestMaterial = instance.materialBase + triangle.materialId;
                closestInstance = instance.instanceId;
                closestBarycentrics = candidate.yz;
                closestNormal = loadTriangleAttributes(
                  triangleIndex, candidate.yz, triangle, instance.worldToLocal
                );
                closestUV = loadTriangleUV(triangleIndex, candidate.yz);
              }
            }
          } else if (blasStackSize + 2u <= 64u) {
            blasStack[blasStackSize] = blasNode.leftChild;
            blasStack[blasStackSize + 1u] = blasNode.rightChild;
            blasStackSize += 2u;
          } else {
            stackOverflow = true;
          }
        }
      }
    } else if (tlasStackSize + 2u <= 64u) {
      tlasStack[tlasStackSize] = tlasNode.leftChild;
      tlasStack[tlasStackSize + 1u] = tlasNode.rightChild;
      tlasStackSize += 2u;
    } else {
      stackOverflow = true;
    }
  }

  var status = STATUS_MISS;
  if (closestTriangle != INVALID_INDEX) status = STATUS_HIT;
  if (stackOverflow) status = STATUS_STACK_OVERFLOW;
  hits[rayIndex] = Hit(
    closestDistance, closestTriangle, closestMaterial, closestInstance,
    closestBarycentrics, status, 0u, closestNormal, 0.0, closestUV, vec2<f32>(0.0)
  );
}
