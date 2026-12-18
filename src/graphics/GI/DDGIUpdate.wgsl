// GGE DDGI GPU update stage. Directional first/second distance moments are projected
// into SH9 per probe so the material bridge can evaluate visibility toward each fragment.
// Input observations must be uniformly distributed over the sphere and radiance
// must be scene-linear. A separate scene capture stage writes this input buffer.
struct RayObservation {
  direction: vec4<f32>, // xyz unit direction, w normalized distance
  radiance: vec4<f32>,  // linear HDR radiance, w=valid flag
};
struct ProbeState {
  offset: vec4<f32>,
  classification: u32,
  validRayCount: u32,
  _pad0: u32,
  _pad1: u32,
};
struct UpdateParams {
  probeCount: u32,
  raysPerProbe: u32,
  _pad0: u32,
  _pad1: u32,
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
  var distanceSH: array<vec2<f32>, 9>;
  for (var c = 0u; c < 9u; c += 1u) {
    sh[c] = vec4<f32>(0.0);
    distanceSH[c] = vec2<f32>(0.0);
  }

  for (var ray = 0u; ray < params.raysPerProbe; ray += 1u) {
    let observation = observations[rayBase + ray];
    if (observation.radiance.w < 0.5) {
      continue;
    }
    let direction = normalize(observation.direction.xyz);
    let normalizedDistance = clamp(observation.direction.w, 0.0, 1.0);
    let distance = normalizedDistance * params.maxDistance;
    let basis = shBasis(direction);
    validCount += 1u;
    if (distance < minDistance * params.maxDistance) {
      minDistance = normalizedDistance;
      closestDirection = direction;
    }
    for (var coefficient = 0u; coefficient < 9u; coefficient += 1u) {
      sh[coefficient] += vec4<f32>(observation.radiance.rgb * basis[coefficient], 0.0);
    }
    for (var coefficient = 0u; coefficient < 9u; coefficient += 1u) {
      distanceSH[coefficient] += vec2<f32>(distance, distance * distance) * basis[coefficient];
    }
  }

  let validFraction = f32(validCount) / max(f32(params.raysPerProbe), 1.0);
  var state = previousProbeStates[probe];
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
    let candidateOffset = state.offset.xyz - closestDirection * penetration;
    let candidateLength = length(candidateOffset);
    let boundedOffset = select(
      candidateOffset,
      candidateOffset * (params.maxRelocation / max(candidateLength, 1e-6)),
      candidateLength > params.maxRelocation
    );
    state.offset = vec4<f32>(boundedOffset, state.offset.w);
  }
  currentProbeStates[probe] = state;

  let invCount = 1.0 / max(f32(validCount), 1.0);
  let irradianceHysteresis = clamp(params.irradianceHysteresis, 0.0, 0.9999);
  let distanceHysteresis = clamp(params.distanceHysteresis, 0.0, 0.9999);
  for (var coefficient = 0u; coefficient < 9u; coefficient += 1u) {
    let index = probe * 9u + coefficient;
    if (validCount == 0u) {
      currentSH[index] = previousSH[index];
      currentDistanceMoments[index] = previousDistanceMoments[index];
    } else {
      let sample = vec4<f32>(sh[coefficient].rgb * (4.0 * PI * invCount), 0.0);
      let sampleMoments = distanceSH[coefficient] * (4.0 * PI * invCount);
      currentSH[index] = mix(sample, previousSH[index], irradianceHysteresis);
      currentDistanceMoments[index] = mix(
        sampleMoments,
        previousDistanceMoments[index],
        distanceHysteresis
      );
    }
  }
}
