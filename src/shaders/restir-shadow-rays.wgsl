struct Surface {
  positionValid: vec4<f32>,
  normalRoughness: vec4<f32>,
  albedoMetalness: vec4<f32>,
  viewDirectionPadding: vec4<f32>,
};

struct Light {
  positionKind: vec4<f32>,
  directionRange: vec4<f32>,
  radianceIntensity: vec4<f32>,
  conePadding: vec4<f32>,
};

struct Reservoir {
  sampleId: u32,
  sampleCount: u32,
  weightSum: f32,
  targetPdf: f32,
};

struct Ray {
  origin: vec3<f32>,
  tMin: f32,
  direction: vec3<f32>,
  tMax: f32,
};

struct Parameters {
  pixelCount: u32,
  lightCount: u32,
  rayBias: f32,
  padding: f32,
};

@group(0) @binding(0) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(1) var<storage, read> lights: array<Light>;
@group(0) @binding(2) var<storage, read> reservoirs: array<Reservoir>;
@group(0) @binding(3) var<storage, read_write> shadowRays: array<Ray>;
@group(0) @binding(4) var<uniform> parameters: Parameters;

const INVALID_SAMPLE: u32 = 0xffffffffu;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixel = invocation.x;
  if (pixel >= parameters.pixelCount) return;
  let reservoir = reservoirs[pixel];
  let surface = surfaces[pixel];
  if (reservoir.sampleId == INVALID_SAMPLE || reservoir.sampleId >= parameters.lightCount ||
      reservoir.sampleCount == 0u || surface.positionValid.w <= 0.0) {
    shadowRays[pixel] = Ray(vec3<f32>(0.0), 0.0, vec3<f32>(0.0), 0.0);
    return;
  }

  let light = lights[reservoir.sampleId];
  let kind = u32(light.positionKind.w);
  var direction = vec3<f32>(0.0);
  var maximumDistance = 1e30;
  if (kind == 0u) {
    direction = normalize(-light.directionRange.xyz);
  } else {
    let delta = light.positionKind.xyz - surface.positionValid.xyz;
    let distance = length(delta);
    if (distance <= parameters.rayBias || distance > light.directionRange.w) {
      shadowRays[pixel] = Ray(vec3<f32>(0.0), 0.0, vec3<f32>(0.0), 0.0);
      return;
    }
    direction = delta / distance;
    maximumDistance = max(distance - parameters.rayBias * 2.0, 0.0);
  }
  let normal = normalize(surface.normalRoughness.xyz);
  let origin = surface.positionValid.xyz + normal * parameters.rayBias;
  shadowRays[pixel] = Ray(origin, parameters.rayBias, direction, maximumDistance);
}
