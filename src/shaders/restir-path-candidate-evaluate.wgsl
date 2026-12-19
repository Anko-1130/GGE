struct Surface {
  positionValid: vec4<f32>,
  normalRoughness: vec4<f32>,
  albedoMetalness: vec4<f32>,
  viewDirectionPadding: vec4<f32>,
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

struct PathCandidate {
  positionDistance: vec4<f32>,
  normalProposalPdf: vec4<f32>,
  radianceTarget: vec4<f32>,
  identity: vec4<u32>,
};

struct Parameters {
  pixelCount: u32,
  candidatesPerPixel: u32,
  padding0: u32,
  padding1: u32,
};

@group(0) @binding(0) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(1) var<storage, read> rays: array<Ray>;
@group(0) @binding(2) var<storage, read> hits: array<Hit>;
@group(0) @binding(3) var<storage, read> pathRadiance: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> candidates: array<PathCandidate>;
@group(0) @binding(5) var<uniform> parameters: Parameters;

const INVALID_INDEX: u32 = 0xffffffffu;
const PI: f32 = 3.141592653589793;

fn luminance(color: vec3<f32>) -> f32 {
  return max(dot(color, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let candidateIndex = invocation.x;
  let candidateCount = parameters.pixelCount * parameters.candidatesPerPixel;
  if (candidateIndex >= candidateCount || candidateIndex >= arrayLength(&candidates)) return;
  let pixel = candidateIndex / parameters.candidatesPerPixel;
  let surface = surfaces[pixel];
  let hit = hits[candidateIndex];
  let ray = rays[candidateIndex];
  let secondaryRadiance = max(pathRadiance[candidateIndex].rgb, vec3<f32>(0.0));
  if (surface.positionValid.w <= 0.0 || ray.tMax <= 0.0) {
    candidates[candidateIndex] = PathCandidate(
      vec4<f32>(0.0), vec4<f32>(0.0), vec4<f32>(0.0),
      vec4<u32>(INVALID_INDEX, INVALID_INDEX, 0u, 0u)
    );
    return;
  }

  let primaryNormal = normalize(surface.normalRoughness.xyz);
  let direction = normalize(ray.direction);
  let cosinePrimary = max(dot(primaryNormal, direction), 0.0);
  if (cosinePrimary <= 0.0 || luminance(secondaryRadiance) <= 1e-8) {
    candidates[candidateIndex] = PathCandidate(
      vec4<f32>(0.0), vec4<f32>(0.0), vec4<f32>(0.0),
      vec4<u32>(INVALID_INDEX, INVALID_INDEX, 0u, 0u)
    );
    return;
  }

  let albedo = surface.albedoMetalness.rgb;
  let diffuse = albedo * ((1.0 - clamp(surface.albedoMetalness.w, 0.0, 1.0)) / PI);
  var secondaryPosition = direction;
  var secondaryNormal = vec3<f32>(0.0);
  var proposalPdf = cosinePrimary / PI;
  var target = luminance(diffuse * secondaryRadiance * cosinePrimary);
  var triangleIndex = INVALID_INDEX;
  var instanceIndex = INVALID_INDEX;
  var materialId = 0u;
  var isEnvironment = true;

  if (hit.status > 1u) {
    candidates[candidateIndex] = PathCandidate(
      vec4<f32>(0.0), vec4<f32>(0.0), vec4<f32>(0.0),
      vec4<u32>(INVALID_INDEX, INVALID_INDEX, 0u, 0u)
    );
    return;
  }
  if (hit.status == 1u && hit.distance > 0.0 && hit.triangleIndex != INVALID_INDEX) {
    let distanceSquared = max(hit.distance * hit.distance, 1e-6);
    secondaryPosition = ray.origin + direction * hit.distance;
    secondaryNormal = normalize(hit.normal);
    if (dot(secondaryNormal, -direction) < 0.0) {
      secondaryNormal = -secondaryNormal;
    }
    let cosineSecondary = max(dot(secondaryNormal, -direction), 0.0);
    if (cosineSecondary <= 0.0) {
      candidates[candidateIndex] = PathCandidate(
        vec4<f32>(0.0), vec4<f32>(0.0), vec4<f32>(0.0),
        vec4<u32>(INVALID_INDEX, INVALID_INDEX, 0u, 0u)
      );
      return;
    }
    let geometry = cosineSecondary / distanceSquared;
    proposalPdf *= geometry;
    target = luminance(diffuse * secondaryRadiance * cosinePrimary * geometry);
    triangleIndex = hit.triangleIndex;
    instanceIndex = hit.instanceIndex;
    materialId = hit.materialId;
    isEnvironment = false;
  }

  let valid = target > 1e-10 && proposalPdf > 1e-10 &&
    target <= 1e30 && proposalPdf <= 1e30;
  if (!valid) {
    candidates[candidateIndex] = PathCandidate(
      vec4<f32>(0.0), vec4<f32>(0.0), vec4<f32>(0.0),
      vec4<u32>(INVALID_INDEX, INVALID_INDEX, 0u, 0u)
    );
    return;
  }

  candidates[candidateIndex] = PathCandidate(
    vec4<f32>(secondaryPosition, select(0.0, hit.distance, !isEnvironment)),
    vec4<f32>(secondaryNormal, proposalPdf),
    vec4<f32>(secondaryRadiance, target),
    vec4<u32>(
      triangleIndex,
      instanceIndex,
      materialId,
      select(0u, 1u, isEnvironment)
    )
  );
}
