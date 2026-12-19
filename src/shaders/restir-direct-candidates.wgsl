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

struct Candidate {
  sampleId: u32,
  flags: u32,
  targetPdf: f32,
  proposalPdf: f32,
  sourceTargetPdf: f32,
  sourceWeightSum: f32,
  sourceSampleCount: u32,
  padding: u32,
};

struct Parameters {
  pixelCount: u32,
  lightCount: u32,
  candidatesPerPixel: u32,
  frameIndex: u32,
};

@group(0) @binding(0) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(1) var<storage, read> lights: array<Light>;
@group(0) @binding(2) var<storage, read_write> candidates: array<Candidate>;
@group(0) @binding(3) var<storage, read_write> pixelRanges: array<vec2<u32>>;
@group(0) @binding(4) var<uniform> parameters: Parameters;

const CANDIDATE_VALID: u32 = 2u;
const INVALID_SAMPLE: u32 = 0xffffffffu;
const PI: f32 = 3.141592653589793;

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

fn evaluateLight(surface: Surface, light: Light) -> vec4<f32> {
  let lightKind = u32(light.positionKind.w);
  var directionToLight = vec3<f32>(0.0);
  var distanceToLight = 1e30;
  var incident = light.radianceIntensity.rgb * light.radianceIntensity.w;
  if (lightKind == 0u) {
    directionToLight = normalize(-light.directionRange.xyz);
  } else {
    let delta = light.positionKind.xyz - surface.positionValid.xyz;
    distanceToLight = length(delta);
    if (distanceToLight <= 1e-5 || distanceToLight > light.directionRange.w) {
      return vec4<f32>(0.0);
    }
    directionToLight = delta / distanceToLight;
    incident /= max(distanceToLight * distanceToLight, 1e-4);
    if (lightKind == 2u) {
      let cone = dot(normalize(light.directionRange.xyz), -directionToLight);
      let coneWeight = smoothstep(light.conePadding.x, light.conePadding.y, cone);
      incident *= coneWeight;
    }
  }
  let noL = max(dot(normalize(surface.normalRoughness.xyz), directionToLight), 0.0);
  if (noL <= 0.0) return vec4<f32>(0.0);
  let roughness = clamp(surface.normalRoughness.w, 0.04, 1.0);
  let metalness = clamp(surface.albedoMetalness.w, 0.0, 1.0);
  let diffuse = surface.albedoMetalness.rgb * ((1.0 - metalness) / PI);
  let viewDirection = normalize(surface.viewDirectionPadding.xyz);
  let halfVector = normalize(viewDirection + directionToLight);
  let noH = max(dot(normalize(surface.normalRoughness.xyz), halfVector), 0.0);
  let voH = max(dot(viewDirection, halfVector), 0.0);
  let alpha = roughness * roughness;
  let alphaSquared = alpha * alpha;
  let denominator = noH * noH * (alphaSquared - 1.0) + 1.0;
  let distribution = alphaSquared / max(PI * denominator * denominator, 1e-6);
  let f0 = mix(vec3<f32>(0.04), surface.albedoMetalness.rgb, metalness);
  let fresnel = f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - voH, 5.0);
  let specular = fresnel * distribution / max(4.0 * noL * max(dot(normalize(surface.normalRoughness.xyz), viewDirection), 1e-4), 1e-4);
  let contribution = (diffuse + specular) * incident * noL;
  let target = dot(contribution, vec3<f32>(0.2126, 0.7152, 0.0722));
  return vec4<f32>(contribution, max(target, 0.0));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixelIndex = invocation.x;
  if (pixelIndex >= parameters.pixelCount) return;
  let offset = pixelIndex * parameters.candidatesPerPixel;
  pixelRanges[pixelIndex] = vec2<u32>(offset, parameters.candidatesPerPixel);
  let surface = surfaces[pixelIndex];
  for (var slot = 0u; slot < parameters.candidatesPerPixel; slot += 1u) {
    let candidateIndex = offset + slot;
    if (pixelIndex * parameters.candidatesPerPixel + slot >= arrayLength(&candidates)) continue;
    let seed = pixelIndex * 0x9e3779b9u ^
      parameters.frameIndex * 0x85ebca6bu ^
      (slot + 1u) * 0xc2b2ae35u;
    if (surface.positionValid.w <= 0.0 || parameters.lightCount == 0u) {
      candidates[candidateIndex] = Candidate(INVALID_SAMPLE, 0u, 0.0, 0.0, 0.0, 0.0, 0u, 0u);
      continue;
    }
    let lightIndex = min(
      u32(random01(seed) * f32(parameters.lightCount)),
      parameters.lightCount - 1u
    );
    let value = evaluateLight(surface, lights[lightIndex]);
    let valid = value.w > 1e-8 && value.w <= 1e30;
    candidates[candidateIndex] = Candidate(
      lightIndex,
      select(0u, CANDIDATE_VALID, valid),
      value.w,
      1.0 / f32(parameters.lightCount),
      0.0, 0.0, 0u, 0u
    );
  }
}
