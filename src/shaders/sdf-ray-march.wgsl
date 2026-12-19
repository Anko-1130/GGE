struct SDFPrimitive {
  kind: u32,
  materialId: u32,
  originalIndex: u32,
  padding1: u32,
  data0: vec4<f32>,
  data1: vec4<f32>,
  data2: vec4<f32>,
};

struct SDFNode {
  boundsMin: vec3<f32>,
  leftChild: u32,
  boundsMax: vec3<f32>,
  rightChild: u32,
  firstPrimitive: u32,
  primitiveCount: u32,
  padding0: u32,
  padding1: u32,
};

struct Ray {
  origin: vec3<f32>,
  tMin: f32,
  direction: vec3<f32>,
  tMax: f32,
};

struct Hit {
  distance: f32,
  primitiveIndex: u32,
  materialId: u32,
  steps: u32,
  normal: vec3<f32>,
  status: u32,
};

struct Parameters {
  rayCount: u32,
  primitiveCount: u32,
  nodeCount: u32,
  maxSteps: u32,
  padding: u32,
  epsilon: f32,
  stepScale: f32,
  minStep: f32,
  paddingFloat: f32,
};

struct SceneSample {
  distance: f32,
  primitiveIndex: u32,
  materialId: u32,
  padding: u32,
};

@group(0) @binding(0) var<storage, read> primitives: array<SDFPrimitive>;
@group(0) @binding(1) var<storage, read> hierarchy: array<SDFNode>;
@group(0) @binding(2) var<storage, read> rays: array<Ray>;
@group(0) @binding(3) var<storage, read_write> hits: array<Hit>;
@group(0) @binding(4) var<uniform> parameters: Parameters;

const INVALID_INDEX: u32 = 0xffffffffu;
const STATUS_MISS: u32 = 0u;
const STATUS_HIT: u32 = 1u;
const STATUS_MAX_STEPS: u32 = 2u;

fn primitiveDistance(point: vec3<f32>, primitive: SDFPrimitive) -> f32 {
  if (primitive.kind == 0u) {
    return length(point - primitive.data0.xyz) - primitive.data0.w;
  }
  if (primitive.kind == 1u) {
    let q = abs(point - primitive.data0.xyz) - primitive.data1.xyz +
      vec3<f32>(primitive.data1.w);
    let outside = length(max(q, vec3<f32>(0.0)));
    return outside + min(max(q.x, max(q.y, q.z)), 0.0) - primitive.data1.w;
  }
  if (primitive.kind == 2u) {
    let pa = point - primitive.data0.xyz;
    let ba = primitive.data1.xyz - primitive.data0.xyz;
    let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-20), 0.0, 1.0);
    return length(pa - ba * h) - primitive.data0.w;
  }
  if (primitive.kind == 3u) {
    let localPoint = point - primitive.data0.xyz;
    return length(vec2<f32>(
      length(localPoint.xz) - primitive.data0.w,
      localPoint.y
    )) - primitive.data1.x;
  }
  return 1e30;
}

fn sdfBoundsLowerBound(point: vec3<f32>, node: SDFNode) -> f32 {
  let outside = max(max(node.boundsMin - point, point - node.boundsMax), vec3<f32>(0.0));
  let outsideDistance = length(outside);
  if (outsideDistance > 0.0) {
    return outsideDistance;
  }
  let farthest = max(abs(point - node.boundsMin), abs(point - node.boundsMax));
  return -length(farthest);
}

fn evaluateScene(point: vec3<f32>) -> SceneSample {
  var result = SceneSample(1e30, INVALID_INDEX, 0u, 0u);
  var stack: array<u32, 64>;
  var stackSize = 1u;
  stack[0] = 0u;
  while (stackSize > 0u) {
    stackSize -= 1u;
    let nodeIndex = stack[stackSize];
    if (nodeIndex >= parameters.nodeCount) {
      continue;
    }
    let node = hierarchy[nodeIndex];
    if (sdfBoundsLowerBound(point, node) >= result.distance) {
      continue;
    }
    if (node.primitiveCount > 0u) {
      for (var offset = 0u; offset < node.primitiveCount; offset += 1u) {
        let primitiveIndex = node.firstPrimitive + offset;
        if (primitiveIndex >= parameters.primitiveCount) {
          continue;
        }
        let primitive = primitives[primitiveIndex];
        let distance = primitiveDistance(point, primitive);
        if (distance < result.distance) {
          result = SceneSample(distance, primitive.originalIndex, primitive.materialId, 0u);
        }
      }
    } else if (stackSize + 2u <= 64u) {
      stack[stackSize] = node.leftChild;
      stack[stackSize + 1u] = node.rightChild;
      stackSize += 2u;
    }
  }
  return result;
}

fn estimateNormal(point: vec3<f32>) -> vec3<f32> {
  let e = max(parameters.epsilon * 0.5, 1e-5);
  let dx = evaluateScene(point + vec3<f32>(e, 0.0, 0.0)).distance -
    evaluateScene(point - vec3<f32>(e, 0.0, 0.0)).distance;
  let dy = evaluateScene(point + vec3<f32>(0.0, e, 0.0)).distance -
    evaluateScene(point - vec3<f32>(0.0, e, 0.0)).distance;
  let dz = evaluateScene(point + vec3<f32>(0.0, 0.0, e)).distance -
    evaluateScene(point - vec3<f32>(0.0, 0.0, e)).distance;
  let gradient = vec3<f32>(dx, dy, dz);
  if (length(gradient) <= 1e-8) {
    return vec3<f32>(0.0, 1.0, 0.0);
  }
  return normalize(gradient);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let rayIndex = invocation.x;
  if (rayIndex >= parameters.rayCount) {
    return;
  }
  let ray = rays[rayIndex];
  let directionLength = length(ray.direction);
  if (directionLength <= 1e-8) {
    hits[rayIndex] = Hit(ray.tMax, INVALID_INDEX, 0u, 0u, vec3<f32>(0.0), STATUS_MISS);
    return;
  }
  let direction = ray.direction / directionLength;
  var distanceAlongRay = ray.tMin;
  var hit = Hit(ray.tMax, INVALID_INDEX, 0u, 0u, vec3<f32>(0.0), STATUS_MISS);
  var completed = false;

  for (var stepIndex = 0u; stepIndex < parameters.maxSteps; stepIndex += 1u) {
    if (distanceAlongRay > ray.tMax) {
      completed = true;
      break;
    }
    let point = ray.origin + direction * distanceAlongRay;
    let sample = evaluateScene(point);
    if (abs(sample.distance) <= parameters.epsilon) {
      hit.distance = distanceAlongRay;
      hit.primitiveIndex = sample.primitiveIndex;
      hit.materialId = sample.materialId;
      hit.steps = stepIndex + 1u;
      hit.normal = estimateNormal(point);
      hit.status = STATUS_HIT;
      completed = true;
      break;
    }
    let advance = max(abs(sample.distance) * parameters.stepScale, parameters.minStep);
    distanceAlongRay += advance;
    hit.steps = stepIndex + 1u;
  }

  if (!completed && hit.status == STATUS_MISS) {
    hit.status = STATUS_MAX_STEPS;
  }
  hits[rayIndex] = hit;
}
