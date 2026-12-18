const PI = Math.PI;
const EPSILON = 1e-7;

function saturate(value) { return Math.max(0, Math.min(1, value)); }
function normalize3(v) {
  const length = Math.hypot(v[0], v[1], v[2]);
  if (length <= EPSILON) throw new RangeError("Cannot normalize a zero vector.");
  return [v[0] / length, v[1] / length, v[2] / length];
}
function validateRoughness(roughness) {
  if (!Number.isFinite(roughness) || roughness < 0 || roughness > 1) {
    throw new RangeError("Roughness must be in [0, 1].");
  }
}
function radicalInverseVdC(bits) {
  bits = ((bits << 16) | (bits >>> 16)) >>> 0;
  bits = (((bits & 0x55555555) << 1) | ((bits & 0xAAAAAAAA) >>> 1)) >>> 0;
  bits = (((bits & 0x33333333) << 2) | ((bits & 0xCCCCCCCC) >>> 2)) >>> 0;
  bits = (((bits & 0x0F0F0F0F) << 4) | ((bits & 0xF0F0F0F0) >>> 4)) >>> 0;
  bits = (((bits & 0x00FF00FF) << 8) | ((bits & 0xFF00FF00) >>> 8)) >>> 0;
  return bits * 2.3283064365386963e-10;
}
function hammersley(index, count) { return [index / count, radicalInverseVdC(index)]; }

/**
 * Heitz visible-normal GGX sampling in a local frame where N=(0,0,1).
 * Returns a sampled microfacet normal. View direction must be in the upper hemisphere.
 */
export function sampleGGXVNDF(view, roughness, u1, u2) {
  validateRoughness(roughness);
  if (![u1, u2].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) {
    throw new RangeError("VNDF sample coordinates must be in [0, 1].");
  }
  const V = normalize3(view);
  if (V[2] <= 0) throw new RangeError("VNDF view direction must be above the surface.");
  const alpha = Math.max(roughness * roughness, 1e-4);
  const Vh = normalize3([alpha * V[0], alpha * V[1], V[2]]);
  const lensq = Vh[0] * Vh[0] + Vh[1] * Vh[1];
  const T1 = lensq > EPSILON
    ? [-Vh[1] / Math.sqrt(lensq), Vh[0] / Math.sqrt(lensq), 0]
    : [1, 0, 0];
  const T2 = [
    Vh[1] * T1[2] - Vh[2] * T1[1],
    Vh[2] * T1[0] - Vh[0] * T1[2],
    Vh[0] * T1[1] - Vh[1] * T1[0]
  ];
  const radius = Math.sqrt(u1);
  const phi = 2 * PI * u2;
  const t1 = radius * Math.cos(phi);
  let t2 = radius * Math.sin(phi);
  const s = 0.5 * (1 + Vh[2]);
  t2 = (1 - s) * Math.sqrt(Math.max(0, 1 - t1 * t1)) + s * t2;
  const Nh = [
    T1[0] * t1 + T2[0] * t2 + Vh[0] * Math.sqrt(Math.max(0, 1 - t1 * t1 - t2 * t2)),
    T1[1] * t1 + T2[1] * t2 + Vh[1] * Math.sqrt(Math.max(0, 1 - t1 * t1 - t2 * t2)),
    T1[2] * t1 + T2[2] * t2 + Vh[2] * Math.sqrt(Math.max(0, 1 - t1 * t1 - t2 * t2))
  ];
  return normalize3([
    alpha * Nh[0],
    alpha * Nh[1],
    Math.max(0, Nh[2])
  ]);
}

export function integrateGGXBRDFLUT(noV, roughness, sampleCount = 1024) {
  if (!Number.isFinite(noV) || noV < 0 || noV > 1) throw new RangeError("NdotV must be in [0, 1].");
  validateRoughness(roughness);
  if (!Number.isInteger(sampleCount) || sampleCount < 64 || sampleCount > 65536) {
    throw new RangeError("BRDF integration sampleCount must be in [64, 65536].");
  }
  const N = [0, 0, 1];
  const V = [Math.sqrt(Math.max(0, 1 - noV * noV)), 0, Math.max(noV, 1e-5)];
  let A = 0;
  let B = 0;
  let energy = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const [u1, u2] = hammersley(i, sampleCount);
    const H = sampleGGXVNDF(V, roughness, u1, u2);
    const VoH = Math.max(V[0] * H[0] + V[1] * H[1] + V[2] * H[2], 0);
    const L = [
      2 * VoH * H[0] - V[0],
      2 * VoH * H[1] - V[1],
      2 * VoH * H[2] - V[2]
    ];
    const NoL = Math.max(L[2], 0);
    const NoH = Math.max(H[2], 0);
    if (NoL <= 0 || NoH <= 0 || VoH <= 0) continue;
    // VNDF sampling cancels D and G1(V) in the estimator. The remaining
    // visibility term is the exact Smith-GGX G1 for the reflected direction.
    const alpha = Math.max(roughness * roughness, 1e-4);
    const alpha2 = alpha * alpha;
    const G1L = (2 * NoL) /
      Math.max(NoL + Math.sqrt(alpha2 + (1 - alpha2) * NoL * NoL), 1e-6);
    const GVis = G1L;
    const Fc = (1 - VoH) ** 5;
    A += (1 - Fc) * GVis;
    B += Fc * GVis;
    energy += GVis;
  }
  const inv = 1 / sampleCount;
  return Object.freeze({ A: A * inv, B: B * inv, singleScatterEnergy: energy * inv });
}

/**
 * Reference Kulla-Conty style multiple-scattering energy compensation.
 * Favg is supplied from the material's Fresnel model; E and Eavg are
 * directional/hemispherical single-scatter albedo estimates from the BRDF LUT.
 */
export function evaluateMultipleScatteringCompensation({
  singleScatterAlbedo,
  averageSingleScatterAlbedo,
  averageFresnel
}) {
  const values = [singleScatterAlbedo, averageSingleScatterAlbedo, averageFresnel];
  if (values.some((v) => !Number.isFinite(v) || v < 0 || v > 1)) {
    throw new RangeError("Albedo and Fresnel inputs must be in [0, 1].");
  }
  const denominator = Math.max(1 - averageFresnel * (1 - averageSingleScatterAlbedo), 1e-5);
  const missingEnergy = (1 - singleScatterAlbedo) *
    (averageFresnel * averageFresnel * averageSingleScatterAlbedo) / denominator;
  return Math.max(0, missingEnergy);
}
