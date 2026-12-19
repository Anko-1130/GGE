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

struct Parameters {
  pixelCount: u32,
  lightCount: u32,
  padding0: u32,
  padding1: u32,
};

@group(0) @binding(0) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(1) var<storage, read> lights: array<Light>;
@group(0) @binding(2) var<storage, read> reservoirs: array<Reservoir>;
@group(0) @binding(3) var<storage, read> visibilityHits: array<u32>;
@group(0) @binding(4) var<storage, read_write> directRadiance: array<vec4<f32>>;
@group(0) @binding(5) var<uniform> parameters: Parameters;

const INVALID_SAMPLE: u32 = 0xffffffffu;
const STATUS_HIT: u32 = 1u;
const PI: f32 = 3.141592653589793;

fn evaluateDirect(surface: Surface, light: Light) -> vec3<f32> {
  let kind = u32(light.positionKind.w);
  var l = vec3<f32>(0.0);
  var incident = light.radianceIntensity.rgb * light.radianceIntensity.w;
  if (kind == 0u) {
    l = normalize(-light.directionRange.xyz);
  } else {
    let delta = light.positionKind.xyz - surface.positionValid.xyz;
    let distanceSquared = dot(delta, delta);
    let distance = sqrt(distanceSquared);
    if (distance <= 1e-5 || distance > light.directionRange.w) return vec3<f32>(0.0);
    l = delta / distance;
    incident /= max(distanceSquared, 1e-4);
    if (kind == 2u) {
      let cone = dot(normalize(light.directionRange.xyz), -l);
      incident *= smoothstep(light.conePadding.x, light.conePadding.y, cone);
    }
  }
  let n = normalize(surface.normalRoughness.xyz);
  let noL = max(dot(n, l), 0.0);
  if (noL <= 0.0) return vec3<f32>(0.0);
  let roughness = clamp(surface.normalRoughness.w, 0.04, 1.0);
  let metalness = clamp(surface.albedoMetalness.w, 0.0, 1.0);
  let diffuse = surface.albedoMetalness.rgb * ((1.0 - metalness) / PI);
  let v = normalize(surface.viewDirectionPadding.xyz);
  let h = normalize(v + l);
  let noH = max(dot(n, h), 0.0);
  let voH = max(dot(v, h), 0.0);
  let alpha = roughness * roughness;
  let alphaSquared = alpha * alpha;
  let d = noH * noH * (alphaSquared - 1.0) + 1.0;
  let distribution = alphaSquared / max(PI * d * d, 1e-6);
  let f0 = mix(vec3<f32>(0.04), surface.albedoMetalness.rgb, metalness);
  let fresnel = f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - voH, 5.0);
  let specular = fresnel * distribution /
    max(4.0 * noL * max(dot(n, v), 1e-4), 1e-4);
  return (diffuse + specular) * incident * noL;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixel = invocation.x;
  if (pixel >= parameters.pixelCount) return;
  let reservoir = reservoirs[pixel];
  let surface = surfaces[pixel];
  if (reservoir.sampleId == INVALID_SAMPLE || reservoir.sampleId >= parameters.lightCount ||
      reservoir.sampleCount == 0u || !(reservoir.targetPdf > 0.0) ||
      !(reservoir.weightSum > 0.0) || surface.positionValid.w <= 0.0) {
    directRadiance[pixel] = vec4<f32>(0.0);
    return;
  }
  let visibilityStatus = visibilityHits[pixel * 16u + 6u];
  if (visibilityStatus != 0u && visibilityStatus != STATUS_HIT) {
    directRadiance[pixel] = vec4<f32>(0.0);
    return;
  }
  if (visibilityStatus == STATUS_HIT) {
    directRadiance[pixel] = vec4<f32>(0.0);
    return;
  }
  let normalization = reservoir.weightSum /
    max(f32(reservoir.sampleCount) * reservoir.targetPdf, 1e-8);
  let contribution = evaluateDirect(surface, lights[reservoir.sampleId]) * normalization;
  directRadiance[pixel] = vec4<f32>(contribution, 1.0);
}
