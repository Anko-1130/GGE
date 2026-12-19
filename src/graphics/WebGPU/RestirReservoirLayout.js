export const RESTIR_CANDIDATE_STRIDE_BYTES = 32;
export const RESTIR_PIXEL_RANGE_STRIDE_BYTES = 8;
export const RESTIR_RESERVOIR_STRIDE_BYTES = 16;
export const RESTIR_CANDIDATE_REUSED = 1;
export const RESTIR_CANDIDATE_VALID = 2;

export function packRestirCandidates(candidates) {
  if (!Array.isArray(candidates)) throw new TypeError("ReSTIR candidates must be an array.");
  const packed = new ArrayBuffer(candidates.length * RESTIR_CANDIDATE_STRIDE_BYTES);
  const words = new Uint32Array(packed);
  const floats = new Float32Array(packed);
  candidates.forEach((candidate, index) => {
    if (!candidate || !Number.isSafeInteger(candidate.sampleId) ||
        candidate.sampleId < 0 || candidate.sampleId > 0xffffffff) {
      throw new RangeError("ReSTIR candidate sampleId must be a uint32.");
    }
    const reused = Boolean(candidate.reused);
    const valid = candidate.valid !== false;
    const targetPdf = candidate.targetPdf;
    const proposalPdf = candidate.proposalPdf ?? 0;
    const sourceTargetPdf = candidate.sourceTargetPdf ?? 0;
    const sourceWeightSum = candidate.sourceWeightSum ?? 0;
    const sourceSampleCount = candidate.sourceSampleCount ?? 0;
    for (const [name, value] of [["targetPdf", targetPdf], ["proposalPdf", proposalPdf],
      ["sourceTargetPdf", sourceTargetPdf], ["sourceWeightSum", sourceWeightSum]]) {
      if (!Number.isFinite(value) || value < 0) {
        throw new RangeError("ReSTIR " + name + " must be finite and non-negative.");
      }
    }
    if (reused) {
      if (sourceTargetPdf <= 0 || sourceWeightSum <= 0 ||
          !Number.isSafeInteger(sourceSampleCount) || sourceSampleCount < 1 || sourceSampleCount > 0xffffffff) {
        throw new RangeError("A reused ReSTIR candidate requires a valid source reservoir.");
      }
    } else if (valid && proposalPdf <= 0) {
      throw new RangeError("A valid fresh ReSTIR candidate requires a positive proposalPdf.");
    }
    const word = index * 8;
    words[word] = candidate.sampleId;
    words[word + 1] = (reused ? RESTIR_CANDIDATE_REUSED : 0) | (valid ? RESTIR_CANDIDATE_VALID : 0);
    floats[word + 2] = targetPdf;
    floats[word + 3] = proposalPdf;
    floats[word + 4] = sourceTargetPdf;
    floats[word + 5] = sourceWeightSum;
    words[word + 6] = sourceSampleCount;
    words[word + 7] = 0;
  });
  return new Uint32Array(packed);
}

export function packRestirPixelRanges(ranges, candidateCount) {
  if (!Array.isArray(ranges)) throw new TypeError("ReSTIR pixel ranges must be an array.");
  if (!Number.isSafeInteger(candidateCount) || candidateCount < 0) {
    throw new RangeError("ReSTIR candidate count must be a non-negative safe integer.");
  }
  const packed = new Uint32Array(ranges.length * 2);
  ranges.forEach((range, index) => {
    if (!range || !Number.isSafeInteger(range.offset) || !Number.isSafeInteger(range.count) ||
        range.offset < 0 || range.count < 0 || range.offset + range.count > candidateCount ||
        range.offset > 0xffffffff || range.count > 0xffffffff) {
      throw new RangeError("ReSTIR pixel range " + index + " is outside the candidate buffer.");
    }
    packed[index * 2] = range.offset;
    packed[index * 2 + 1] = range.count;
  });
  return packed;
}
