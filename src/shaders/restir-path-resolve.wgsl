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
  padding0: u32,
  padding1: u32,
  padding2: u32,
};

@group(0) @binding(0) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(1) var<storage, read> reservoirs: array<Reservoir>;
@group(0) @binding(2) var<storage, read> visibilityHits: array<Hit>;
@group(0) @binding(3) var<storage, read_write> outputRadiance: array<vec4<f32>>;
@group(0) @binding(4) var<uniform> parameters: Parameters;

const INVALID_INDEX: u32 = 0xffffffffu;
const PI: f32 = 3.141592653589793;

fn smithG1(noX: f32, roughness: f32) -> f32 {
  let alphaSquared = max(roughness * roughness * roughness * roughness, 1e-6);
  return 2.0 * noX / max(noX + sqrt(alphaSquared + (1.0 - alphaSquared) * noX * noX), 1e-8);
}

fn evaluateBRDF(surface: Surface, lightDirection: vec3<f32>) -> vec3<f32> {
  let normal = normalize(surface.normalRoughness.xyz);
  let viewDirection = normalize(surface.viewDirectionPadding.xyz);
  let noV = max(dot(normal, viewDirection), 0.0);
  let noL = max(dot(normal, lightDirection), 0.0);
  if (noV <= 0.0 || noL <= 0.0) return vec3<f32>(0.0);
  let halfVector = normalize(viewDirection + lightDirection);
  let noH = max(dot(normal, halfVector), 0.0);
  let voH = max(dot(viewDirection, halfVector), 0.0);
  let roughness = clamp(surface.normalRoughness.w, 0.02, 1.0);
  let metalness = clamp(surface.albedoMetalness.w, 0.0, 1.0);
  let alpha = max(roughness * roughness, 0.001);
  let alphaSquared = alpha * alpha;
  let denominator = noH * noH * (alphaSquared - 1.0) + 1.0;
  let distribution = alphaSquared / max(PI * denominator * denominator, 1e-8);
  let geometry = smithG1(noV, roughness) * smithG1(noL, roughness);
  let albedo = surface.albedoMetalness.rgb;
  let f0 = mix(vec3<f32>(0.04), albedo, metalness);
  let fresnel = f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - clamp(voH, 0.0, 1.0), 5.0);
  let specular = fresnel * distribution * geometry / max(4.0 * noV * noL, 1e-7);
  let diffuse = albedo * ((1.0 - metalness) / PI) * (vec3<f32>(1.0) - fresnel);
  return diffuse + specular;
}

fn luminance(color: vec3<f32>) -> f32 {
  return max(dot(color, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0);
}

fn evaluateContribution(surface: Surface, candidate: PathCandidate) -> vec3<f32> {
  let radiance = max(candidate.radianceTarget.rgb, vec3<f32>(0.0));
  if (candidate.identity.w == 1u) {
    let direction = normalize(candidate.positionDistance.xyz);
    let cosine = max(dot(normalize(surface.normalRoughness.xyz), direction), 0.0);
    return evaluateBRDF(surface, direction) * radiance * cosine;
  }
  let delta = candidate.positionDistance.xyz - surface.positionValid.xyz;
  let distanceSquared = dot(delta, delta);
  if (distanceSquared <= 1e-8) return vec3<f32>(0.0);
  let direction = delta * inverseSqrt(distanceSquared);
  let cosinePrimary = max(dot(normalize(surface.normalRoughness.xyz), direction), 0.0);
  let secondaryNormal = normalize(candidate.normalProposalPdf.xyz);
  let cosineSecondary = max(dot(secondaryNormal, -direction), 0.0);
  let geometry = cosinePrimary * cosineSecondary / distanceSquared;
  return evaluateBRDF(surface, direction) * radiance * geometry;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixel = invocation.x;
  if (pixel >= parameters.pixelCount) return;
  let reservoir = reservoirs[pixel];
  let candidate = reservoir.candidate;
  let surface = surfaces[pixel];
  if (surface.positionValid.w <= 0.0 || reservoir.sampleCount == 0u ||
      !(reservoir.weightSum > 0.0) || !(reservoir.targetPdf > 1e-10) ||
      (candidate.identity.x == INVALID_INDEX && candidate.identity.w == 0u)) {
    outputRadiance[pixel] = vec4<f32>(0.0);
    return;
  }
  if (candidate.identity.w != 1u) {
    let hit = visibilityHits[pixel];
    if (hit.status != 0u) {
      outputRadiance[pixel] = vec4<f32>(0.0);
      return;
    }
  }
  let contribution = evaluateContribution(surface, candidate);
  let normalization = reservoir.weightSum /
    max(f32(reservoir.sampleCount) * reservoir.targetPdf, 1e-10);
  let result = contribution * normalization;
  outputRadiance[pixel] = vec4<f32>(result, 1.0);
}
