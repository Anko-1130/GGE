import { generateACES2TargetParameters } from "../Color/ACES2Parameters.js";

export const SRGB_TO_AP1 = Object.freeze([
  0.6130974024, 0.3395231462, 0.0473794514,
  0.0701937225, 0.9163538778, 0.0134523997,
  0.0206155929, 0.1095697729, 0.8698146342
]);

export function packACES2GLSLTables(parameters) {
  if (parameters?.schema !== "gge.aces2.target.v1") {
    throw new TypeError("Expected generated ACES 2 target parameters.");
  }
  if (!Array.isArray(parameters.cuspTable) ||
      parameters.cuspTable.length !== 362 ||
      !Array.isArray(parameters.upperGamma) ||
      parameters.upperGamma.length !== 362 ||
      !Array.isArray(parameters.reachM) ||
      parameters.reachM.length !== 362) {
    throw new RangeError("ACES 2 GLSL tables must contain exactly 362 padded entries.");
  }

  const gamut = new Float32Array(362 * 4);
  const reach = new Float32Array(362 * 4);
  for (let index = 0; index < 362; index += 1) {
    const entry = parameters.cuspTable[index];
    const gamma = parameters.upperGamma[index];
    const reachM = parameters.reachM[index];
    if (!Array.isArray(entry) || entry.length !== 3 ||
        ![...entry, gamma, reachM].every(Number.isFinite)) {
      throw new TypeError("ACES 2 GLSL lookup table contains invalid values.");
    }
    // GLSL table channels match the WGSL GamutEntry layout: hue, cusp J,
    // cusp M, upper-hull gamma inverse. Reach uses the first channel.
    gamut.set([entry[2], entry[0], entry[1], gamma], index * 4);
    reach.set([reachM, 0, 0, 0], index * 4);
  }
  return Object.freeze({ gamut, reach });
}

export function createACES2GLSLParameters(target = "rec709") {
  const generated = generateACES2TargetParameters(target);
  const tables = packACES2GLSLTables(generated);
  return Object.freeze({ generated, tables });
}

export const ACES2_VERTEX_SHADER = `precision highp float;
in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const ACES2_FRAGMENT_SHADER = `precision highp float;
precision highp int;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tInput;
uniform sampler2D tBloom;
uniform sampler2D tGamutTable;
uniform sampler2D tReachTable;
uniform float uExposure;
uniform float uBloomStrength;

uniform mat3 uAp0ToAp1;
uniform mat3 uAp1ToAp0;
uniform mat3 uDisplayRgbFromLimitRgb;

uniform mat3 uInputRgbToCam;
uniform mat3 uInputCamToRgb;
uniform mat3 uInputConeToAab;
uniform mat3 uInputAabToCone;
uniform vec4 uInputCamScalars; // FLn, Cz, inverse Cz, AwJ
uniform float uInputInvAwJ;

uniform mat3 uLimitRgbToCam;
uniform mat3 uLimitCamToRgb;
uniform mat3 uLimitConeToAab;
uniform mat3 uLimitAabToCone;
uniform vec4 uLimitCamScalars; // FLn, Cz, inverse Cz, AwJ
uniform float uLimitInvAwJ;

uniform float uPeakNits;
uniform int uTransferPQ;
uniform float uToneG;
uniform float uToneT1;
uniform float uToneS2;
uniform float uToneM2;
uniform float uToneNR;
uniform float uToneForwardLimit;
uniform float uLimitJMax;
uniform float uModelGammaInv;
uniform float uChromaSat;
uniform float uChromaSatThreshold;
uniform float uChromaCompression;
uniform float uChromaScale;
uniform float uMidJ;
uniform float uFocusDistance;
uniform float uLowerHullGammaInv;

const float PI = 3.141592653589793;
const float REF_LUMINANCE = 100.0;
const float CAM_NL_OFFSET = 27.13;
const mat3 SRGB_TO_AP1 = mat3(
  0.6130974024, 0.0701937225, 0.0206155929,
  0.3395231462, 0.9163538778, 0.1095697729,
  0.0473794514, 0.0134523997, 0.8698146342
);

float wrapHue(float hue) {
  return hue - floor(hue / 360.0) * 360.0;
}

float camCompress(float value) {
  float q = pow(abs(value), 0.42);
  return sign(value) * q / (CAM_NL_OFFSET + q);
}

float camExpand(float value) {
  float a = min(abs(value), 0.99);
  float expanded = pow((CAM_NL_OFFSET * a) / max(1.0 - a, 1e-6), 1.0 / 0.42);
  return sign(value) * expanded;
}

vec3 rgbToJMh(vec3 rgb, mat3 rgbToCam, mat3 coneToAab, vec4 scalars) {
  vec3 lms = rgbToCam * rgb;
  vec3 compressed = vec3(
    camCompress(lms.x),
    camCompress(lms.y),
    camCompress(lms.z)
  );
  vec3 aab = coneToAab * compressed;
  if (aab.x <= 0.0) return vec3(0.0);
  return vec3(
    100.0 * pow(aab.x, scalars.y),
    length(aab.yz),
    wrapHue(atan(aab.z, aab.y) * (180.0 / PI))
  );
}

vec3 jmhToRgb(vec3 jmh, mat3 aabToCone, mat3 camToRgb, vec4 scalars) {
  float angle = jmh.z * (PI / 180.0);
  float A = pow(max(jmh.x, 0.0) * 0.01, scalars.z);
  vec3 aab = vec3(A, jmh.y * cos(angle), jmh.y * sin(angle));
  vec3 cone = aabToCone * aab;
  vec3 lms = vec3(camExpand(cone.x), camExpand(cone.y), camExpand(cone.z));
  return camToRgb * lms;
}

float achromaticJToY(float J, vec4 scalars) {
  float A = pow(abs(J) * 0.01, scalars.z);
  float Ra = scalars.w * A;
  float compressed = CAM_NL_OFFSET * min(Ra, 0.99) / max(1.0 - min(Ra, 0.99), 1e-6);
  return pow(max(compressed, 0.0), 1.0 / 0.42) / max(scalars.x, 1e-8);
}

float yToAchromaticJ(float Y, vec4 scalars, float invAwJ) {
  float flY = pow(abs(Y) * scalars.x, 0.42);
  float Ra = flY / (CAM_NL_OFFSET + flY);
  return sign(Y) * 100.0 * pow(max(Ra * invAwJ, 0.0), scalars.y);
}

float toneScale(float value) {
  float f = uToneM2 * pow(max(0.0, value) / max(value + uToneS2, 1e-8), uToneG);
  float h = max(f * f / max(f + uToneT1, 1e-8), 0.0);
  return h * uToneNR;
}

float toe(float value, float limit, float k1Input, float k2Input) {
  if (value > limit) return value;
  float k2 = max(k2Input, 0.001);
  float k1 = sqrt(k1Input * k1Input + k2 * k2);
  float k3 = (limit + k1) / max(limit + k2, 1e-8);
  float minusB = k3 * value - k1;
  float minusC = k2 * k3 * value;
  return 0.5 * (minusB + sqrt(max(minusB * minusB + 4.0 * minusC, 0.0)));
}

float chromaNorm(float hue) {
  float radians = hue * PI / 180.0;
  float a = cos(radians);
  float b = sin(radians);
  float c2 = a*a - b*b;
  float s2 = 2.0*a*b;
  float c3 = 4.0*a*a*a - 3.0*a;
  float s3 = 3.0*b - 4.0*b*b*b;
  return (
    11.34072*a + 16.46899*c2 + 7.88380*c3 +
    14.66441*b - 6.37224*s2 + 9.19364*s3 + 77.12896
  ) * uChromaScale;
}

int cuspUpperIndex(float hue) {
  float wrapped = wrapHue(hue);
  int lo = 0;
  int hi = 361;
  for (int iteration = 0; iteration < 9; iteration++) {
    if (lo + 1 >= hi) break;
    int mid = (lo + hi) / 2;
    float midHue = texelFetch(tGamutTable, ivec2(mid, 0), 0).r;
    if (wrapped > midHue) lo = mid;
    else hi = mid;
  }
  return hi;
}

vec4 sampleGamutCusp(float hue) {
  float wrapped = wrapHue(hue);
  int hi = cuspUpperIndex(hue);
  vec4 a = texelFetch(tGamutTable, ivec2(hi - 1, 0), 0);
  vec4 b = texelFetch(tGamutTable, ivec2(hi, 0), 0);
  float t = (wrapped - a.x) / max(b.x - a.x, 1e-6);
  return mix(a, b, t);
}

float sampleReachM(float hue) {
  float wrapped = wrapHue(hue);
  int index = int(floor(wrapped));
  float a = texelFetch(tReachTable, ivec2(index + 1, 0), 0).r;
  float b = texelFetch(tReachTable, ivec2(index + 2, 0), 0).r;
  return mix(a, b, wrapped - float(index));
}

float sampleUpperHullGamma(float hue) {
  return sampleGamutCusp(hue).w;
}

float remapReinhard(float scale, float normalizedDistance) {
  return scale * normalizedDistance / max(1.0 + normalizedDistance, 1e-8);
}

float remapM(float M, float gamutBoundaryM, float reachBoundaryM) {
  float boundaryRatio = gamutBoundaryM / max(reachBoundaryM, 1e-8);
  float proportion = max(boundaryRatio, 0.75);
  float threshold = proportion * gamutBoundaryM;
  if (M <= threshold || proportion >= 1.0) return M;
  float offset = M - threshold;
  float gamutOffset = gamutBoundaryM - threshold;
  float reachOffset = reachBoundaryM - threshold;
  float scale = reachOffset / max((reachOffset / max(gamutOffset, 1e-8)) - 1.0, 1e-8);
  return threshold + remapReinhard(scale, offset / max(scale, 1e-8));
}

float smoothMinScaled(float a, float b, float reference) {
  float s = 0.12 * reference;
  float h = max(s - abs(a - b), 0.0) / max(s, 1e-8);
  return min(a, b) - h*h*h*s/6.0;
}

float solveJIntersect(float J, float M, float focusJ, float maxJ, float gain) {
  float ms = M / max(gain, 1e-8);
  float a = ms / max(focusJ, 1e-8);
  if (J < focusJ) {
    float b = 1.0 - ms;
    float c = -J;
    float determinant = max(b*b - 4.0*a*c, 0.0);
    return -2.0*c / max(b + sqrt(determinant), 1e-8);
  }
  float b = -(1.0 + ms + maxJ*a);
  float c = maxJ*ms + J;
  float determinant = max(b*b - 4.0*a*c, 0.0);
  return -2.0*c / min(b - sqrt(determinant), -1e-8);
}

float lineBoundaryM(
  float axisJ, float slope, float inverseGamma,
  float maxJ, float maxM, float referenceJ
) {
  float shifted = referenceJ * pow(max(axisJ / max(referenceJ, 1e-8), 1e-8), inverseGamma);
  return shifted * maxM / max(maxJ - slope*maxM, 1e-8);
}

vec3 gamutCompress(vec3 jmh) {
  float J = jmh.x;
  float M = jmh.y;
  float hue = wrapHue(jmh.z);
  if (J <= 0.0) return vec3(0.0, 0.0, hue);
  if (M < 0.0 || J > uLimitJMax) return vec3(J, 0.0, hue);

  vec4 cusp = sampleGamutCusp(hue);
  float cuspJ = cusp.y;
  float cuspM = cusp.z;
  float analyticalThreshold = mix(cuspJ, uLimitJMax, 0.3);
  float focusJ = mix(cuspJ, uMidJ, min(1.0, 1.3 - cuspJ / max(uLimitJMax, 1e-8)));
  float gain = uLimitJMax * uFocusDistance;
  if (J > analyticalThreshold) {
    float adjust = log(max(
      (uLimitJMax - analyticalThreshold) / max(0.0001, uLimitJMax - J),
      1e-8
    )) / log(10.0);
    gain *= adjust*adjust + 1.0;
  }

  float sourceIntersect = solveJIntersect(J, M, focusJ, uLimitJMax, gain);
  float direction = sourceIntersect >= focusJ
    ? uLimitJMax - sourceIntersect
    : sourceIntersect;
  float slope = direction * (sourceIntersect - focusJ) / (max(focusJ, 1e-8) * gain);
  float cuspIntersect = solveJIntersect(cuspJ, cuspM, focusJ, uLimitJMax, gain);
  float lowerM = lineBoundaryM(
    sourceIntersect, slope, uLowerHullGammaInv, cuspJ, cuspM, cuspIntersect
  );
  float upperM = lineBoundaryM(
    uLimitJMax - sourceIntersect, -slope, sampleUpperHullGamma(hue),
    uLimitJMax - cuspJ, cuspM, uLimitJMax - cuspIntersect
  );
  float gamutBoundaryM = smoothMinScaled(lowerM, upperM, cuspM);
  if (gamutBoundaryM <= 0.0) return vec3(J, 0.0, hue);

  float reachBoundaryM = lineBoundaryM(
    sourceIntersect, slope, uModelGammaInv, uLimitJMax,
    sampleReachM(hue), uLimitJMax
  );
  float mappedM = remapM(M, gamutBoundaryM, reachBoundaryM);
  return vec3(sourceIntersect + mappedM*slope, mappedM, hue);
}

vec3 chromaCompress(vec3 jmh, float toneJ) {
  float M = jmh.y;
  if (M != 0.0) {
    float nJ = toneJ / uLimitJMax;
    float snJ = max(1.0 - nJ, 0.0);
    float norm = max(chromaNorm(jmh.z), 1e-6);
    float limit = pow(nJ, uModelGammaInv) * sampleReachM(jmh.z) / norm;
    float toeLimit = limit - 0.001;
    float toeSat = snJ * uChromaSat;
    float toeThreshold = sqrt(nJ*nJ + uChromaSatThreshold);
    float toeCompr = nJ * uChromaCompression;
    M = M * pow(max(toneJ / max(jmh.x, 1e-8), 1e-8), uModelGammaInv) / norm;
    M = limit - toe(limit - M, toeLimit, toeSat, toeThreshold);
    M = toe(M, limit, toeCompr, snJ) * norm;
  }
  return vec3(toneJ, M, jmh.z);
}

vec3 aces2RenderingTransform(vec3 acesAP0) {
  vec3 ap1 = clamp(
    uAp0ToAp1 * acesAP0,
    vec3(0.0),
    vec3(uToneForwardLimit)
  );
  vec3 ap0 = uAp1ToAp0 * ap1;
  vec3 jmh = rgbToJMh(
    ap0, uInputRgbToCam, uInputConeToAab, uInputCamScalars
  );
  float Y = achromaticJToY(jmh.x, uInputCamScalars);
  float toneY = toneScale(Y / REF_LUMINANCE);
  float toneJ = yToAchromaticJ(toneY, uInputCamScalars, uInputInvAwJ);
  vec3 toneMapped = chromaCompress(jmh, toneJ);
  vec3 gamutMapped = gamutCompress(toneMapped);
  return jmhToRgb(
    gamutMapped, uLimitAabToCone, uLimitCamToRgb, uLimitCamScalars
  );
}

float pqEncodeNits(float nits) {
  const float m1 = 2610.0 / 16384.0;
  const float m2 = 2523.0 / 32.0;
  const float c1 = 3424.0 / 4096.0;
  const float c2 = 2413.0 / 128.0;
  const float c3 = 2392.0 / 128.0;
  float y = pow(clamp(nits / 10000.0, 0.0, 1.0), m1);
  return pow((c1 + c2*y) / (1.0 + c3*y), m2);
}

vec3 displayEncode(vec3 linearLimitRgb) {
  vec3 displayLinear = max(uDisplayRgbFromLimitRgb * linearLimitRgb, vec3(0.0));
  if (uTransferPQ == 1) {
    return vec3(
      pqEncodeNits(displayLinear.x * REF_LUMINANCE),
      pqEncodeNits(displayLinear.y * REF_LUMINANCE),
      pqEncodeNits(displayLinear.z * REF_LUMINANCE)
    );
  }
  // Academy's Rec.709 ODT uses BT.1886 inverse EOTF, not sRGB encoding.
  return pow(clamp(displayLinear, 0.0, 1.0), vec3(1.0 / 2.4));
}

void main() {
  vec4 source = texture(tInput, vUv);
  vec3 sceneLinear = max((source.rgb + texture(tBloom, vUv).rgb * uBloomStrength) * uExposure, vec3(0.0));
  vec3 sceneAP1 = SRGB_TO_AP1 * sceneLinear;
  vec3 sceneAP0 = uAp1ToAp0 * sceneAP1;
  vec3 rendered = aces2RenderingTransform(sceneAP0);
  vec3 peakClamped = clamp(rendered, vec3(0.0), vec3(uPeakNits / REF_LUMINANCE));
  vec3 encoded = displayEncode(peakClamped);
  fragColor = vec4(encoded, source.a);
}
`;

export function createACES2GLSLUniforms(parameters, textures) {
  if (parameters?.schema !== "gge.aces2.target.v1") {
    throw new TypeError("Expected generated ACES 2 target parameters.");
  }
  const p = parameters;
  const matrix = (values) => values;
  const input = p.jmh.input;
  const limit = p.jmh.limit;
  return {
    tInput: { value: null },
    tBloom: { value: null },
    uBloomStrength: { value: 0 },
    tGamutTable: { value: textures.gamut },
    tReachTable: { value: textures.reach },
    uExposure: { value: 1 },
    uAp0ToAp1: { value: matrix(p.matrices.ap0ToAp1) },
    uAp1ToAp0: { value: matrix(p.matrices.ap1ToAp0) },
    uDisplayRgbFromLimitRgb: { value: matrix(p.matrices.displayRgbFromLimitRgb) },
    uInputRgbToCam: { value: matrix(input.rgbToCam) },
    uInputCamToRgb: { value: matrix(input.camToRgb) },
    uInputConeToAab: { value: matrix(input.coneToAab) },
    uInputAabToCone: { value: matrix(input.aabToCone) },
    uInputCamScalars: { value: [input.fln, input.cz, input.invCz, input.awJ] },
    uInputInvAwJ: { value: input.invAwJ },
    uLimitRgbToCam: { value: matrix(limit.rgbToCam) },
    uLimitCamToRgb: { value: matrix(limit.camToRgb) },
    uLimitConeToAab: { value: matrix(limit.coneToAab) },
    uLimitAabToCone: { value: matrix(limit.aabToCone) },
    uLimitCamScalars: { value: [limit.fln, limit.cz, limit.invCz, limit.awJ] },
    uLimitInvAwJ: { value: limit.invAwJ },
    uPeakNits: { value: p.target.peakLuminance },
    uTransferPQ: { value: p.target.eotf === "PQ" ? 1 : 0 },
    uToneG: { value: p.toneScale.g },
    uToneT1: { value: p.toneScale.t1 },
    uToneS2: { value: p.toneScale.s2 },
    uToneM2: { value: p.toneScale.m2 },
    uToneNR: { value: p.toneScale.nr },
    uToneForwardLimit: { value: p.toneScale.forwardLimit },
    uLimitJMax: { value: p.limitJMax },
    uModelGammaInv: { value: p.modelGammaInv },
    uChromaSat: { value: p.chroma.sat },
    uChromaSatThreshold: { value: p.chroma.satThr },
    uChromaCompression: { value: p.chroma.compr },
    uChromaScale: { value: p.chroma.chromaScale },
    uMidJ: { value: p.gamut.midJ },
    uFocusDistance: { value: p.gamut.focusDist },
    uLowerHullGammaInv: { value: p.gamut.lowerHullGammaInv }
  };
}
