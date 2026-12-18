// GGE DDGI GPU update kernels.
// The raster capture pass writes directional distance observations; a material/radiance
// capture pass supplies the matching radiance and direction records to this compute stage.
struct RayObservation {
  direction: vec4<f32>, // xyz unit direction, w normalized distance
  radiance: vec4<f32>,  // linear HDR radiance, w=valid flag
};
struct ProbeState {
  offset: vec4<f32>,
  classification: u32, // 0 inactive, 1 active, 2 relocation
  validRayCount: u32,
  _pad0: u32,
  _pad1: u32,
};
struct UpdateParams {
  probeCount: u32,
  raysPerProbe: u32,
  coefficientCount: u32,
  _pad: u32,
  maxDistance: f32,
  relocationThreshold: f32,
  maxRelocation: f32,
  minimumValidFraction: f32,
  irradianceHysteresis: f32,
  distanceHysteresis: f32,
  _pad2: vec2<f32>,
};
@group(0) @binding(0) var<storage, read> observations: array<RayObservation>;
@group(0) @binding(1) var<storage, read> previousSH: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> currentSH: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> previousDistanceMoments: array<vec2<f32>>;
@group(0) @binding(4) var<storage, read_write> currentDistanceMoments: array<vec2<f32>>;
@group(0) @binding(5) var<storage, read> previousProbeStates: array<ProbeState>;
@group(0) @binding(6) var<storage, read_write> currentProbeStates: array<ProbeState>;
@group(0) @binding(7) var<uniform> params: UpdateParams;

const PI: f32 = 3.141592653589793;
fn shBasis(d: vec3<f32>) -> array<f32, 9> {
  return array<f32, 9>(
    0.2820947918,
    0.4886025119 * d.y,
    0.4886025119 * d.z,
    0.4886025119 * d.x,
    1.0925484306 * d.x * d.y,
    1.0925484306 * d.y * d.z,
    0.3153915653 * (3.0 * d.z * d.z - 1.0),
    1.0925484306 * d.x * d.z,
    0.5462742153 * (d.x * d.x - d.y * d.y)
  );
}
@compute @workgroup_size(64)
fn updateProbe(@builtin(global_invocation_id) gid: vec3<u32>) {
  let probe = gid.x;
  if (probe >= params.probeCount) { return; }
  let rayBase = probe * params.raysPerProbe;
  var validCount = 0u;
  var minDistance = 1.0;
  var closestDirection = vec3<f32>(0.0);
  var sh: array<vec4<f32>, 9>;
  for (var c = 0u; c < 9u; c += 1u) { sh[c] = vec4<f32>(0.0); }
  var distanceMean = 0.0;
  var distanceMean2 = 0.0;
  for (var r = 0u; r < params.raysPerProbe; r += 1u) {
    let observation = observations[rayBase + r];
    if (observation.radiance.w < 0.5) { continue; }
    let direction = normalize(observation.direction.xyz);
    let distance = clamp(observation.direction.w, 0.0, 1.0);
    let basis = shBasis(direction);
    validCount += 1u;
    if (distance < minDistance) {
      minDistance = distance;
      closestDirection = direction;
    }
    distanceMean += distance;
    distanceMean2 += distance * distance;
    for (var c = 0u; c < 9u; c += 1u) {
      sh[c] += vec4<f32>(observation.radiance.rgb * basis[c], 0.0);
    }
  }
  let validFraction = f32(validCount) / max(f32(params.raysPerProbe), 1.0);
  let previous = previousProbeStates[probe];
  var state = previous;
  state.validRayCount = validCount;
  if (validFraction < params.minimumValidFraction) {
    state.classification = 0u;
  } else if (minDistance * params.maxDistance < params.relocationThreshold) {
    state.classification = 2u;
  } else {
    state.classification = 1u;
  }
  if (state.classification == 2u && validCount > 0u) {
    let penetration = max(params.relocationThreshold - minDistance * params.maxDistance, 0.0);
    let correction = min(penetration, params.maxRelocation);
    state.offset = vec4<f32>(state.offset.xyz - closestDirection * correction, state.offset.w);
  }
  currentProbeStates[probe] = state;
  let hasSamples = validCount > 0u;
  let invCount = 1.0 / max(f32(validCount), 1.0);
  let irradianceH = clamp(params.irradianceHysteresis, 0.0, 0.9999);
  let distanceH = clamp(params.distanceHysteresis, 0.0, 0.9999);
  for (var c = 0u; c < 9u; c += 1u) {
    let index = probe * 9u + c;
    let sample = select(vec4<f32>(0.0), sh[c] * (4.0 * PI * invCount), hasSamples);
    currentSH[index] = mix(sample, previousSH[index], irradianceH);
  }
  let dIndex = probe;
  let distanceSample = select(vec2<f32>(0.0), vec2<f32>(distanceMean, distanceMean2) * invCount, hasSamples);
  currentDistanceMoments[dIndex] = mix(distanceSample, previousDistanceMoments[dIndex], distanceH);
}
