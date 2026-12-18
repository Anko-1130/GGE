const EPSILON = 1e-6;

export function evaluateSoftKneeBloomContribution(luminance, threshold, knee) {
  if (![luminance, threshold, knee].every(Number.isFinite) ||
      luminance < 0 || threshold < 0 || knee <= 0) {
    throw new RangeError("Bloom luminance and threshold must be non-negative and knee must be positive.");
  }
  const soft = Math.min(Math.max(luminance - threshold + knee, 0), 2 * knee);
  const softContribution = soft * soft / (4 * knee);
  const hardContribution = Math.max(luminance - threshold, 0);
  return Math.min(1, Math.max(hardContribution, softContribution) / Math.max(luminance, EPSILON));
}