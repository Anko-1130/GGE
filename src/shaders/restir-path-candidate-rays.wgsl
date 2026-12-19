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

struct Parameters {
  pixelCount: u32,
  candidatesPerPixel: u32,
  frameIndex: u32,
  rayBias: f32,
};

@group(0) @binding(0) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(1) var<storage, read_write> candidateRays: array<Ray>;
@group(0) @binding(2) var<uniform> parameters: Parameters;

const PI: f32 = 3.141592653589793;
const TWO_PI: f32 = 6.283185307179586;

fn hash32(input: u32) -> u32 {
  var value = input;
  value ^= value >> 16u;
  value *= 0x7feb352du;
  value ^= value >> 15u;
  value *= 0x846ca68bu;
  value ^= value >> 16u;
  return value;
}

fn random01(seed: u32) -> f32 {
  return f32(hash32(seed) >> 8u) * (1.0 / 16777216.0);
}

fn makeBasis(normal: vec3<f32>) -> mat3x3<f32> {
  let helper = select(vec3<f32>(0.0, 0.0, 1.0),
    vec3<f32>(0.0, 1.0, 0.0), abs(normal.z) > 0.999);
  let tangent = normalize(cross(helper, normal));
  return mat3x3<f32>(tangent, cross(normal, tangent), normal);
}

fn sampleCosine(normal: vec3<f32>, seed: u32) -> vec3<f32> {
  let u = random01(seed);
  let v = random01(seed ^ 0xa511e9b3u);
  let radius = sqrt(u);
  let angle = TWO_PI * v;
  let local = vec3<f32>(
    radius * cos(angle),
    radius * sin(angle),
    sqrt(max(1.0 - u, 0.0))
  );
  return normalize(makeBasis(normal) * local);
}

fn sampleGGX(normal: vec3<f32>, roughness: f32, seed: u32) -> vec3<f32> {
  let alpha = max(roughness * roughness, 0.001);
  let alphaSquared = alpha * alpha;
  let u = random01(seed);
  let v = random01(seed ^ 0x63d83595u);
  let angle = TWO_PI * u;
  let cosine = sqrt((1.0 - v) / max(1.0 + (alphaSquared - 1.0) * v, 1e-6));
  let sine = sqrt(max(1.0 - cosine * cosine, 0.0));
  return normalize(makeBasis(normal) *
    vec3<f32>(sine * cos(angle), sine * sin(angle), cosine));
}

fn sampleBRDFDirection(surface: Surface, seed: u32) -> vec3<f32> {
  let normal = normalize(surface.normalRoughness.xyz);
  let viewDirection = normalize(surface.viewDirectionPadding.xyz);
  let roughness = clamp(surface.normalRoughness.w, 0.02, 1.0);
  let metalness = clamp(surface.albedoMetalness.w, 0.0, 1.0);
  let specularProbability = clamp(0.25 + 0.5 * metalness, 0.05, 0.95);
  if (random01(seed ^ 0x94d049bbu) < specularProbability) {
    let halfVector = sampleGGX(normal, roughness, seed);
    let reflected = reflect(-viewDirection, halfVector);
    if (dot(reflected, normal) > 0.0) return normalize(reflected);
  }
  return sampleCosine(normal, seed ^ 0x369dea0fu);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let candidateIndex = invocation.x;
  let candidateCount = parameters.pixelCount * parameters.candidatesPerPixel;
  if (candidateIndex >= candidateCount || candidateIndex >= arrayLength(&candidateRays)) return;
  let pixelIndex = candidateIndex / parameters.candidatesPerPixel;
  let surface = surfaces[pixelIndex];
  if (surface.positionValid.w <= 0.0) {
    candidateRays[candidateIndex] = Ray(vec3<f32>(0.0), 0.0, vec3<f32>(0.0), 0.0);
    return;
  }
  let normal = normalize(surface.normalRoughness.xyz);
  let seed = candidateIndex * 0x9e3779b9u ^ parameters.frameIndex * 0x85ebca6bu;
  let direction = sampleBRDFDirection(surface, seed);
  candidateRays[candidateIndex] = Ray(
    surface.positionValid.xyz + normal * parameters.rayBias,
    parameters.rayBias,
    direction,
    1e30
  );
}
