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
  maxSampleCount: u32,
  frameIndex: u32,
};

@group(0) @binding(0) var<storage, read> currentReservoirs: array<Reservoir>;
@group(0) @binding(1) var<storage, read> previousReservoirs: array<Reservoir>;
@group(0) @binding(2) var<storage, read> reprojectedPixels: array<u32>;
@group(0) @binding(3) var<storage, read> spatialNeighbors: array<vec4<u32>>;
@group(0) @binding(4) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(5) var<storage, read> lights: array<Light>;
@group(0) @binding(6) var<storage, read_write> outputReservoirs: array<Reservoir>;
@group(0) @binding(7) var<uniform> parameters: Parameters;

const INVALID_SAMPLE: u32 = 0xffffffffu;
const PI: f32 = 3.141592653589793;
const EPSILON: f32 = 1e-8;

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

fn evaluateTarget(surface: Surface, light: Light) -> f32 {
  let lightKind = u32(light.positionKind.w);
  var l = vec3<f32>(0.0);
  var incident = light.radianceIntensity.rgb * light.radianceIntensity.w;
  if (lightKind == 0u) {
    l = normalize(-light.directionRange.xyz);
  } else {
    let delta = light.positionKind.xyz - surface.positionValid.xyz;
    let distanceSquared = dot(delta, delta);
    let distance = sqrt(distanceSquared);
    if (distance <= 1e-5 || distance > light.directionRange.w) return 0.0;
    l = delta / distance;
    incident /= max(distanceSquared, 1e-4);
    if (lightKind == 2u) {
      let cone = dot(normalize(light.directionRange.xyz), -l);
      incident *= smoothstep(light.conePadding.x, light.conePadding.y, cone);
    }
  }
  let n = normalize(surface.normalRoughness.xyz);
  let noL = max(dot(n, l), 0.0);
  if (noL <= 0.0) return 0.0;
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
  let radiance = (diffuse + specular) * incident * noL;
  return max(dot(radiance, vec3<f32>(0.2126, 0.7152, 0.0722)), 0.0);
}

fn mergeReservoir(
  pixelIndex: u32,
  source: Reservoir,
  surface: Surface,
  seed: u32,
  selectedSample: ptr<function, u32>,
  selectedTarget: ptr<function, f32>,
  weightSum: ptr<function, f32>,
  sampleCount: ptr<function, u32>
) {
  if (source.sampleId == INVALID_SAMPLE || source.sampleId >= parameters.lightCount ||
      source.sampleCount == 0u || !(source.targetPdf > EPSILON) ||
      !(source.weightSum > 0.0) || source.weightSum > 1e30 ||
      source.targetPdf > 1e30) return;
  let target = evaluateTarget(surface, lights[source.sampleId]);
  if (!(target > 0.0) || target > 1e30) return;
  let weight = target * source.weightSum / source.targetPdf;
  if (!(weight > 0.0) || weight > 1e30) return;
  let nextWeight = *weightSum + weight;
  if (random01(seed) < weight / max(nextWeight, EPSILON)) {
    *selectedSample = source.sampleId;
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
  let base = currentReservoirs[pixel];
  let surface = surfaces[pixel];
  if (surface.positionValid.w <= 0.0) {
    outputReservoirs[pixel] = Reservoir(INVALID_SAMPLE, 0u, 0.0, 0.0);
    return;
  }

  var selectedSample = base.sampleId;
  var selectedTarget = base.targetPdf;
  var weightSum = base.weightSum;
  var sampleCount = base.sampleCount;
  if (base.sampleId == INVALID_SAMPLE || base.sampleId >= parameters.lightCount ||
      base.sampleCount == 0u || !(base.weightSum > 0.0) || !(base.targetPdf > EPSILON)) {
    selectedSample = INVALID_SAMPLE;
    selectedTarget = 0.0;
    weightSum = 0.0;
    sampleCount = 0u;
  }

  let previousPixel = reprojectedPixels[pixel];
  if (previousPixel != INVALID_SAMPLE && previousPixel < arrayLength(&previousReservoirs)) {
    mergeReservoir(
      pixel,
      previousReservoirs[previousPixel],
      surface,
      pixel * 0x9e3779b9u ^ parameters.frameIndex * 0x85ebca6bu ^ 0x68bc21ebu,
      &selectedSample, &selectedTarget, &weightSum, &sampleCount
    );
  }

  let neighbors = spatialNeighbors[pixel];
  for (var neighborIndex = 0u; neighborIndex < 4u; neighborIndex += 1u) {
    let neighborPixel = neighbors[neighborIndex];
    if (neighborPixel == INVALID_SAMPLE || neighborPixel >= parameters.pixelCount || neighborPixel == pixel) {
      continue;
    }
    mergeReservoir(
      pixel,
      currentReservoirs[neighborPixel],
      surface,
      pixel * 0x9e3779b9u ^ parameters.frameIndex * 0x85ebca6bu ^
        (neighborIndex + 1u) * 0xc2b2ae35u,
      &selectedSample, &selectedTarget, &weightSum, &sampleCount
    );
  }

  if (sampleCount > parameters.maxSampleCount && sampleCount > 0u) {
    weightSum *= f32(parameters.maxSampleCount) / f32(sampleCount);
    sampleCount = parameters.maxSampleCount;
  }
  outputReservoirs[pixel] = Reservoir(selectedSample, sampleCount, weightSum, selectedTarget);
}
