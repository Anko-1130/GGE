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
  pixelCount: u32,
  lightCount: u32,
  padding0: u32,
  padding1: u32,
};
@group(0) @binding(0) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(1) var<storage, read> lights: array<Light>;
@group(0) @binding(2) var<storage, read> reservoirs: array<Reservoir>;
@group(0) @binding(3) var<storage, read> visibilityHits: array<Hit>;
@group(0) @binding(4) var<storage, read_write> outputRadiance: array<vec4<f32>>;
@group(0) @binding(5) var<uniform> parameters: Parameters;
const INVALID_SAMPLE: u32 = 0xffffffffu;
const PI: f32 = 3.141592653589793;
fn smithG1(noX: f32, roughness: f32) -> f32 {
  let a2 = max(pow(roughness, 4.0), 1e-6);
  return 2.0 * noX / max(noX + sqrt(a2 + (1.0 - a2) * noX * noX), 1e-8);
}
fn evaluateBRDF(surface: Surface, l: vec3<f32>) -> vec3<f32> {
  let n = normalize(surface.normalRoughness.xyz);
  let v = normalize(surface.viewDirectionPadding.xyz);
  let noV = max(dot(n, v), 0.0);
  let noL = max(dot(n, l), 0.0);
  if (noV <= 0.0 || noL <= 0.0) { return vec3<f32>(0.0); }
  let h = normalize(v + l);
  let noH = max(dot(n, h), 0.0);
  let voH = max(dot(v, h), 0.0);
  let roughness = clamp(surface.normalRoughness.w, 0.04, 1.0);
  let metalness = clamp(surface.albedoMetalness.w, 0.0, 1.0);
  let alpha = max(roughness * roughness, 0.001);
  let a2 = alpha * alpha;
  let d = noH * noH * (a2 - 1.0) + 1.0;
  let distribution = a2 / max(PI * d * d, 1e-8);
  let albedo = max(surface.albedoMetalness.rgb, vec3<f32>(0.0));
  let f0 = mix(vec3<f32>(0.04), albedo, metalness);
  let fresnel = f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - voH, 5.0);
  let geometry = smithG1(noV, roughness) * smithG1(noL, roughness);
  let specular = fresnel * distribution * geometry / max(4.0 * noV * noL, 1e-7);
  let diffuse = albedo * ((1.0 - metalness) / PI) * (vec3<f32>(1.0) - fresnel);
  return diffuse + specular;
}
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixel = invocation.x;
  if (pixel >= parameters.pixelCount) { return; }
  let surface = surfaces[pixel];
  let reservoir = reservoirs[pixel];
  if (surface.positionValid.w <= 0.0 || reservoir.sampleCount == 0u ||
      reservoir.sampleId >= parameters.lightCount || !(reservoir.weightSum > 0.0) ||
      !(reservoir.targetPdf > 1e-8) || visibilityHits[pixel].triangleIndex != INVALID_SAMPLE) {
    outputRadiance[pixel] = vec4<f32>(0.0);
    return;
  }
  let light = lights[reservoir.sampleId];
  let kind = u32(light.positionKind.w);
  var direction = normalize(-light.directionRange.xyz);
  var incident = light.radianceIntensity.rgb * light.radianceIntensity.w;
  if (kind != 0u) {
    let delta = light.positionKind.xyz - surface.positionValid.xyz;
    let distanceSquared = dot(delta, delta);
    let distance = sqrt(distanceSquared);
    if (distance <= 1e-5 || distance > light.directionRange.w) {
      outputRadiance[pixel] = vec4<f32>(0.0);
      return;
    }
    direction = delta / distance;
    incident /= max(distanceSquared, 1e-4);
    if (kind == 2u) {
      let cone = dot(normalize(light.directionRange.xyz), -direction);
      incident *= smoothstep(light.conePadding.x, light.conePadding.y, cone);
    }
  }
  let brdf = evaluateBRDF(surface, direction);
  let cosine = max(dot(normalize(surface.normalRoughness.xyz), direction), 0.0);
  let normalization = reservoir.weightSum /
    max(f32(reservoir.sampleCount) * reservoir.targetPdf, 1e-8);
  let radiance = brdf * incident * cosine * normalization;
  outputRadiance[pixel] = vec4<f32>(max(radiance, vec3<f32>(0.0)), 1.0);
}
