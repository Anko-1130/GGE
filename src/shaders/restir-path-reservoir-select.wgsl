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
  candidatesPerPixel: u32,
  maxSampleCount: u32,
  frameIndex: u32,
};

@group(0) @binding(0) var<storage, read> candidates: array<PathCandidate>;
@group(0) @binding(1) var<storage, read_write> reservoirs: array<Reservoir>;
@group(0) @binding(2) var<uniform> parameters: Parameters;

const INVALID_INDEX: u32 = 0xffffffffu;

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

fn invalidCandidate() -> PathCandidate {
  return PathCandidate(
    vec4<f32>(0.0), vec4<f32>(0.0), vec4<f32>(0.0),
    vec4<u32>(INVALID_INDEX, INVALID_INDEX, 0u, 0u)
  );
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixel = invocation.x;
  if (pixel >= parameters.pixelCount) return;
  var selected = invalidCandidate();
  var selectedTarget = 0.0;
  var weightSum = 0.0;
  var sampleCount = 0u;
  let base = pixel * parameters.candidatesPerPixel;
  for (var slot = 0u; slot < parameters.candidatesPerPixel; slot += 1u) {
    let candidateIndex = base + slot;
    if (candidateIndex >= arrayLength(&candidates)) continue;
    let candidate = candidates[candidateIndex];
    let target = candidate.radianceTarget.w;
    let proposal = candidate.normalProposalPdf.w;
    if (candidate.identity.x == INVALID_INDEX &&
        candidate.identity.w == 0u) continue;
    if (!(target > 1e-10) || !(proposal > 1e-10) ||
        target > 1e30 || proposal > 1e30) continue;
    let weight = target / proposal;
    let nextWeight = weightSum + weight;
    if (random01(pixel * 0x9e3779b9u ^
        parameters.frameIndex * 0x85ebca6bu ^
        (slot + 1u) * 0xc2b2ae35u) < weight / max(nextWeight, 1e-20)) {
      selected = candidate;
      selectedTarget = target;
    }
    weightSum = nextWeight;
    sampleCount += 1u;
  }
  if (sampleCount > parameters.maxSampleCount && sampleCount > 0u) {
    weightSum *= f32(parameters.maxSampleCount) / f32(sampleCount);
    sampleCount = parameters.maxSampleCount;
  }
  reservoirs[pixel] = Reservoir(selected, weightSum, sampleCount, selectedTarget, 0u);
}
