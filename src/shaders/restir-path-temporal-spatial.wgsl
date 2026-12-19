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

struct Parameters {
  pixelCount: u32,
  maxSampleCount: u32,
  frameIndex: u32,
  padding: u32,
};

@group(0) @binding(0) var<storage, read> currentReservoirs: array<Reservoir>;
@group(0) @binding(1) var<storage, read> previousReservoirs: array<Reservoir>;
@group(0) @binding(2) var<storage, read> reprojectedPixels: array<u32>;
@group(0) @binding(3) var<storage, read> spatialNeighbors: array<vec4<u32>>;
@group(0) @binding(4) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(5) var<storage, read_write> outputReservoirs: array<Reservoir>;
@group(0) @binding(6) var<uniform> parameters: Parameters;

const INVALID_INDEX: u32 = 0xffffffffu;
const PI: f32 = 3.141592653589793;
const EPSILON: f32 = 1e-10;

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

fn reevaluateTarget(surface: Surface, candidate: PathCandidate) -> f32 {
  if (surface.positionValid.w <= 0.0 ||
      candidate.identity.x == INVALID_INDEX && candidate.identity.w == 0u) return 0.0;
  let radiance = max(candidate.radianceTarget.rgb, vec3<f32>(0.0));
  if (candidate.identity.w == 1u) {
    let direction = normalize(candidate.positionDistance.xyz);
    let cosine = max(dot(normalize(surface.normalRoughness.xyz), direction), 0.0);
    return luminance(evaluateBRDF(surface, direction) * radiance * cosine);
  }
  let delta = candidate.positionDistance.xyz - surface.positionValid.xyz;
  let distanceSquared = dot(delta, delta);
  if (distanceSquared <= 1e-8) return 0.0;
  let direction = delta * inverseSqrt(distanceSquared);
  let cosinePrimary = max(dot(normalize(surface.normalRoughness.xyz), direction), 0.0);
  let secondaryNormal = normalize(candidate.normalProposalPdf.xyz);
  let cosineSecondary = max(dot(secondaryNormal, -direction), 0.0);
  if (cosinePrimary <= 0.0 || cosineSecondary <= 0.0) return 0.0;
  let geometry = cosinePrimary * cosineSecondary / distanceSquared;
  return luminance(evaluateBRDF(surface, direction) * radiance * geometry);
}

fn invalidCandidate() -> PathCandidate {
  return PathCandidate(
    vec4<f32>(0.0), vec4<f32>(0.0), vec4<f32>(0.0),
    vec4<u32>(INVALID_INDEX, INVALID_INDEX, 0u, 0u)
  );
}

fn mergeReservoir(
  source: Reservoir,
  surface: Surface,
  seed: u32,
  selected: ptr<function, PathCandidate>,
  selectedTarget: ptr<function, f32>,
  weightSum: ptr<function, f32>,
  sampleCount: ptr<function, u32>
) {
  if (source.sampleCount == 0u || !(source.weightSum > 0.0) ||
      !(source.targetPdf > EPSILON) || source.weightSum > 1e30 ||
      source.targetPdf > 1e30) return;
  let target = reevaluateTarget(surface, source.candidate);
  if (!(target > EPSILON) || target > 1e30) return;
  let weight = target * source.weightSum / source.targetPdf;
  if (!(weight > 0.0) || weight > 1e30) return;
  let nextWeight = *weightSum + weight;
  if (random01(seed) < weight / max(nextWeight, EPSILON)) {
    *selected = source.candidate;
    *selectedTarget = target;
  }
  *weightSum = nextWeight;
  if (source.sampleCount > 0xffffffffu - *sampleCount) {
    *sampleCount = 0xffffffffu;
  } else {
    *sampleCount += source.sampleCount;
  }
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixel = invocation.x;
  if (pixel >= parameters.pixelCount) return;
  let surface = surfaces[pixel];
  if (surface.positionValid.w <= 0.0) {
    outputReservoirs[pixel] = Reservoir(invalidCandidate(), 0.0, 0u, 0.0, 0u);
    return;
  }
  var selected = invalidCandidate();
  var selectedTarget = 0.0;
  var weightSum = 0.0;
  var sampleCount = 0u;
  mergeReservoir(
    currentReservoirs[pixel], surface,
    pixel * 0x9e3779b9u ^ parameters.frameIndex * 0x85ebca6bu,
    &selected, &selectedTarget, &weightSum, &sampleCount
  );
  let previousPixel = reprojectedPixels[pixel];
  if (previousPixel != INVALID_INDEX && previousPixel < arrayLength(&previousReservoirs)) {
    mergeReservoir(
      previousReservoirs[previousPixel], surface,
      pixel * 0x9e3779b9u ^ parameters.frameIndex * 0x68bc21ebu,
      &selected, &selectedTarget, &weightSum, &sampleCount
    );
  }
  let neighbors = spatialNeighbors[pixel];
  for (var index = 0u; index < 4u; index += 1u) {
    let neighbor = neighbors[index];
    if (neighbor == INVALID_INDEX || neighbor >= parameters.pixelCount || neighbor == pixel) continue;
    mergeReservoir(
      currentReservoirs[neighbor], surface,
      pixel * 0x9e3779b9u ^ parameters.frameIndex * 0x85ebca6bu ^
        (index + 1u) * 0xc2b2ae35u,
      &selected, &selectedTarget, &weightSum, &sampleCount
    );
  }
  if (sampleCount > parameters.maxSampleCount && sampleCount > 0u) {
    weightSum *= f32(parameters.maxSampleCount) / f32(sampleCount);
    sampleCount = parameters.maxSampleCount;
  }
  outputReservoirs[pixel] = Reservoir(selected, weightSum, sampleCount, selectedTarget, 0u);
}
