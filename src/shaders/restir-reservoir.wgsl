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

struct Reservoir {
  sampleId: u32,
  sampleCount: u32,
  weightSum: f32,
  targetPdf: f32,
};

struct Parameters {
  pixelCount: u32,
  frameIndex: u32,
  maxSampleCount: u32,
  padding: u32,
};

@group(0) @binding(0) var<storage, read> candidates: array<Candidate>;
@group(0) @binding(1) var<storage, read> pixelRanges: array<vec2<u32>>;
@group(0) @binding(2) var<storage, read_write> reservoirs: array<Reservoir>;
@group(0) @binding(3) var<uniform> parameters: Parameters;

const CANDIDATE_VALID: u32 = 2u;
const CANDIDATE_REUSED: u32 = 1u;
const EPSILON: f32 = 1e-8;
const INVALID_SAMPLE: u32 = 0xffffffffu;

fn hash32(input: u32) -> u32 {
  var value = input;
  value = value ^ (value >> 16u);
  value = value * 0x7feb352du;
  value = value ^ (value >> 15u);
  value = value * 0x846ca68bu;
  value = value ^ (value >> 16u);
  return value;
}

fn random01(seed: u32) -> f32 {
  return f32(hash32(seed) >> 8u) * (1.0 / 16777216.0);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixelIndex = invocation.x;
  if (pixelIndex >= parameters.pixelCount) {
    return;
  }

  let range = pixelRanges[pixelIndex];
  let totalCandidates = arrayLength(&candidates);
  var selectedSample = INVALID_SAMPLE;
  var selectedTargetPdf = 0.0;
  var weightSum = 0.0;
  var sampleCount = 0u;

  // Validate the range before indexing the runtime-sized candidate buffer.
  if (range.x > totalCandidates || range.y > totalCandidates - range.x) {
    reservoirs[pixelIndex] = Reservoir(INVALID_SAMPLE, 0u, 0.0, 0.0);
    return;
  }

  for (var localIndex = 0u; localIndex < range.y; localIndex += 1u) {
    let candidate = candidates[range.x + localIndex];
    if ((candidate.flags & CANDIDATE_VALID) == 0u) {
      continue;
    }
    if (!(candidate.targetPdf >= 0.0) || candidate.targetPdf > 1e30) {
      continue;
    }

    var candidateWeight = 0.0;
    var representedSamples = 1u;
    if ((candidate.flags & CANDIDATE_REUSED) != 0u) {
      if (!(candidate.sourceTargetPdf > EPSILON) ||
          candidate.sourceTargetPdf > 1e30 ||
          !(candidate.sourceWeightSum > 0.0) ||
          candidate.sourceWeightSum > 1e30 ||
          candidate.sourceSampleCount == 0u) {
        continue;
      }
      candidateWeight = candidate.targetPdf * candidate.sourceWeightSum /
        max(candidate.sourceTargetPdf, EPSILON);
      representedSamples = candidate.sourceSampleCount;
    } else {
      if (!(candidate.proposalPdf > EPSILON) || candidate.proposalPdf > 1e30) {
        continue;
      }
      candidateWeight = candidate.targetPdf / max(candidate.proposalPdf, EPSILON);
    }

    if (!(candidateWeight >= 0.0) || candidateWeight > 1e30) {
      continue;
    }

    let nextWeightSum = weightSum + candidateWeight;
    if (candidateWeight > 0.0 && nextWeightSum > 0.0) {
      let seed = pixelIndex * 0x9e3779b9u ^
        parameters.frameIndex * 0x85ebca6bu ^
        (localIndex + 1u) * 0xc2b2ae35u;
      if (random01(seed) < candidateWeight / nextWeightSum) {
        selectedSample = candidate.sampleId;
        selectedTargetPdf = candidate.targetPdf;
      }
    }
    weightSum = nextWeightSum;
    if (representedSamples > 0xffffffffu - sampleCount) {
      sampleCount = 0xffffffffu;
    } else {
      sampleCount += representedSamples;
    }
  }

  if (sampleCount > parameters.maxSampleCount && sampleCount > 0u) {
    weightSum *= f32(parameters.maxSampleCount) / f32(sampleCount);
    sampleCount = parameters.maxSampleCount;
  }

  reservoirs[pixelIndex] = Reservoir(
    selectedSample,
    sampleCount,
    weightSum,
    selectedTargetPdf
  );
}
