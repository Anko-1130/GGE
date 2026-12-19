struct Surface {
  positionValid: vec4<f32>,
  normalRoughness: vec4<f32>,
  albedoMetalness: vec4<f32>,
  viewDirectionPadding: vec4<f32>,
};

struct PathCandidate {
  positionDistance: vec4<f32>,
  normalProposalPdf: vec4<f32>,
  radianceTarget: vec4<f32>,
  identity: vec4<u32>,
};

struct Reservoir {
  candidate: PathCandidate,
  weightSum: f32,
  sampleCount: u32,
  targetPdf: f32,
  padding: u32,
};

struct Ray {
  origin: vec3<f32>,
  tMin: f32,
  direction: vec3<f32>,
  tMax: f32,
};

struct Parameters {
  pixelCount: u32,
  rayBias: f32,
  padding0: u32,
  padding1: u32,
};

@group(0) @binding(0) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(1) var<storage, read> reservoirs: array<Reservoir>;
@group(0) @binding(2) var<storage, read_write> visibilityRays: array<Ray>;
@group(0) @binding(3) var<uniform> parameters: Parameters;

const INVALID_INDEX: u32 = 0xffffffffu;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixel = invocation.x;
  if (pixel >= parameters.pixelCount) return;
  let reservoir = reservoirs[pixel];
  let candidate = reservoir.candidate;
  let surface = surfaces[pixel];
  if (surface.positionValid.w <= 0.0 || reservoir.sampleCount == 0u ||
      candidate.identity.x == INVALID_INDEX && candidate.identity.w == 0u ||
      candidate.identity.w == 1u) {
    visibilityRays[pixel] = Ray(vec3<f32>(0.0), 0.0, vec3<f32>(0.0), 0.0);
    return;
  }
  let delta = candidate.positionDistance.xyz - surface.positionValid.xyz;
  let distance = length(delta);
  if (distance <= parameters.rayBias * 2.0) {
    visibilityRays[pixel] = Ray(vec3<f32>(0.0), 0.0, vec3<f32>(0.0), 0.0);
    return;
  }
  let direction = delta / distance;
  let normal = normalize(surface.normalRoughness.xyz);
  visibilityRays[pixel] = Ray(
    surface.positionValid.xyz + normal * parameters.rayBias,
    parameters.rayBias,
    direction,
    max(distance - parameters.rayBias * 2.0, 0.0)
  );
}
