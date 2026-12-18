// ACES 2 Output Transform — WGSL rendering and display-encoding stages.
// Ported from the Academy ACES Core Lib.Academy.OutputTransform.ctl (Apache-2.0).
// Target-dependent JMh matrices and 360-degree cusp/reach/hull tables are generated
// by the host initialization path and uploaded as immutable storage buffers.
// This is intentionally not an ACES 1 fitted tone curve.
struct JMhParams {
  rgbToCam: mat3x3<f32>,
  camToRgb: mat3x3<f32>,
  coneToAab: mat3x3<f32>,
  aabToCone: mat3x3<f32>,
  fln: f32,
  cz: f32,
  invCz: f32,
  awJ: f32,
};
struct OutputParams {
  ap0ToAp1: mat3x3<f32>,
  ap1ToAp0: mat3x3<f32>,
  inputCam: JMhParams,
  limitCam: JMhParams,
  displayRgbFromLimitRgb: mat3x3<f32>,
  peakNits: f32,
  paperWhiteNits: f32, // reserved for UI/reference-white policy; ACES display encoding is 100-nit referenced
  transfer: u32, // 0=sRGB, 1=ST2084 PQ
  scaleWhite: u32, // reserved; Academy ODT has no post-transform white multiplier
  width: u32,
  height: u32,
  inputIsAP1: u32, // 1 when input texture contains ACEScg/AP1; 0 for ACES2065-1/AP0
  _pad1: vec4<f32>,
  // tone-scale parameters (Academy init_TSParams)
  tsN: f32,
  tsNR: f32,
  tsG: f32,
  tsT1: f32,
  tsCT: f32,
  tsS2: f32,
  tsU2: f32,
  tsM2: f32,
  tsForwardLimit: f32,
  limitJMax: f32,
  modelGammaInv: f32,
  sat: f32,
  satThr: f32,
  compr: f32,
  chromaScale: f32,
  midJ: f32,
  focusDist: f32,
  lowerHullGammaInv: f32,
};
struct GamutEntry {
  // x=hue degrees, y=cusp J, z=cusp M, w=upper hull gamma inverse
  cusp: vec4<f32>,
  // x=reach M at limit J; remaining components reserved
  reach: vec4<f32>,
};
@group(0) @binding(0) var inputACES: texture_2d<f32>;
@group(0) @binding(1) var outputEncoded: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<uniform> p: OutputParams;
@group(0) @binding(3) var<storage, read> gamutTable: array<GamutEntry>; // 362 entries, hue-sorted with wrap padding
@group(0) @binding(4) var<storage, read> reachTable: array<f32>; // 362 entries, uniform 1-degree hue samples with wrap padding

const PI: f32 = 3.141592653589793;
const REF_LUMINANCE: f32 = 100.0;
const CAM_NL_OFFSET: f32 = 27.13;
const CAM_NL_SCALE: f32 = 400.0;
const TABLE_SIZE: u32 = 360u;

fn signCopy(x: f32, signSource: f32) -> f32 { return sign(signSource) * abs(x); }
fn wrapHue(h: f32) -> f32 { return h - floor(h / 360.0) * 360.0; }
fn camCompress(x: f32) -> f32 {
  let a = pow(abs(x), 0.42) / (CAM_NL_OFFSET + pow(abs(x), 0.42));
  return signCopy(a, x);
}
fn camExpand(x: f32) -> f32 {
  let a = min(abs(x), 0.99);
  return signCopy(pow((CAM_NL_OFFSET * a) / max(1.0 - a, 1e-6), 1.0 / 0.42), x);
}
fn rgbToJMh(rgb: vec3<f32>, c: JMhParams) -> vec3<f32> {
  let lms = c.rgbToCam * rgb;
  let compressed = vec3<f32>(camCompress(lms.x), camCompress(lms.y), camCompress(lms.z));
  let aab = c.coneToAab * compressed;
  if (aab.x <= 0.0) { return vec3<f32>(0.0); }
  let J = 100.0 * pow(aab.x, c.cz);
  let M = length(aab.yz);
  let h = wrapHue(atan2(aab.z, aab.y) * (180.0 / PI));
  return vec3<f32>(J, M, h);
}
fn jmhToRgb(jmh: vec3<f32>, c: JMhParams) -> vec3<f32> {
  let hr = jmh.z * (PI / 180.0);
  let A = pow(max(jmh.x, 0.0) * 0.01, c.invCz);
  let aab = vec3<f32>(A, jmh.y * cos(hr), jmh.y * sin(hr));
  let cone = c.aabToCone * aab;
  let lms = vec3<f32>(camExpand(cone.x), camExpand(cone.y), camExpand(cone.z));
  return c.camToRgb * lms;
}
fn achromaticJToY(J: f32, c: JMhParams) -> f32 {
  let A = pow(abs(J) * 0.01, c.invCz);
  let Ra = c.awJ * A;
  let flY = CAM_NL_OFFSET * min(Ra, 0.99) / max(1.0 - min(Ra, 0.99), 1e-6);
  return pow(max(flY, 0.0), 1.0 / 0.42) / max(c.fln, 1e-8);
}
fn yToAchromaticJ(Y: f32, c: JMhParams) -> f32 {
  let flY = pow(abs(Y) * c.fln, 0.42);
  let Ra = flY / (CAM_NL_OFFSET + flY);
  return signCopy(100.0 * pow(max(Ra / max(c.awJ, 1e-8), 0.0), c.cz), Y);
}
fn toneScale(x: f32) -> f32 {
  let f = p.tsM2 * pow(max(0.0, x) / max(x + p.tsS2, 1e-8), p.tsG);
  let h = max(f * f / max(f + p.tsT1, 1e-8), 0.0);
  return h * p.tsNR;
}
fn toe(x: f32, limit: f32, k1in: f32, k2in: f32) -> f32 {
  if (x > limit) { return x; }
  let k2 = max(k2in, 0.001);
  let k1 = sqrt(k1in * k1in + k2 * k2);
  let k3 = (limit + k1) / max(limit + k2, 1e-8);
  let mb = k3 * x - k1;
  let mc = k2 * k3 * x;
  return 0.5 * (mb + sqrt(max(mb * mb + 4.0 * mc, 0.0)));
}
fn chromaNorm(h: f32) -> f32 {
  let r = h * PI / 180.0;
  let a = cos(r); let b = sin(r);
  let c2 = a*a - b*b; let s2 = 2.0*a*b;
  let c3 = 4.0*a*a*a - 3.0*a; let s3 = 3.0*b - 4.0*b*b*b;
  return (11.34072*a + 16.46899*c2 + 7.88380*c3 + 14.66441*b - 6.37224*s2 + 9.19364*s3 + 77.12896) * p.chromaScale;
}
fn sampleGamutCusp(h: f32) -> vec4<f32> {
  let wrapped = wrapHue(h);
  var lo = 0u;
  var hi = 361u;
  for (var iteration = 0u; iteration < 9u; iteration += 1u) {
    if (lo + 1u >= hi) { break; }
    let mid = (lo + hi) / 2u;
    if (wrapped > gamutTable[mid].cusp.x) { lo = mid; } else { hi = mid; }
  }
  let a = gamutTable[hi - 1u].cusp;
  let b = gamutTable[hi].cusp;
  let t = (wrapped - a.x) / max(b.x - a.x, 1e-6);
  return mix(a,b,t);
}
fn sampleReachM(h: f32) -> f32 {
  let wrapped = wrapHue(h);
  let index = u32(floor(wrapped));
  let t = wrapped - f32(index);
  return mix(reachTable[index + 1u],reachTable[index + 2u],t);
}
// Academy stores Cusp and Upper Hull Gamma in the same padded table, but
// samples the gamma values by a uniform one-degree hue index rather than by
// interpolating the non-uniform corner-aware Cusp hue coordinates.
fn sampleUpperHullGamma(h: f32) -> f32 {
  let wrapped = wrapHue(h);
  let index = u32(floor(wrapped));
  let t = wrapped - f32(index);
  return mix(gamutTable[index + 1u].cusp.w,gamutTable[index + 2u].cusp.w,t);
}
fn remapReinhard(scale: f32, nd: f32) -> f32 {
  return scale * nd / max(1.0 + nd, 1e-8);
}
fn remapM(M: f32, gamutBoundaryM: f32, reachBoundaryM: f32) -> f32 {
  let boundaryRatio = gamutBoundaryM / max(reachBoundaryM, 1e-8);
  let proportion = max(boundaryRatio, 0.75);
  let threshold = proportion * gamutBoundaryM;
  if (M <= threshold || proportion >= 1.0) { return M; }
  let offset = M - threshold;
  let gamutOffset = gamutBoundaryM - threshold;
  let reachOffset = reachBoundaryM - threshold;
  let scale = reachOffset / max((reachOffset / max(gamutOffset, 1e-8)) - 1.0, 1e-8);
  return threshold + remapReinhard(scale, offset / max(scale, 1e-8));
}
fn smoothMinScaled(a: f32, b: f32, reference: f32) -> f32 {
  let s = 0.12 * reference;
  let h = max(s - abs(a-b), 0.0) / max(s, 1e-8);
  return min(a,b) - h*h*h*s/6.0;
}
fn solveJIntersect(J: f32, M: f32, focusJ: f32, maxJ: f32, gain: f32) -> f32 {
  let ms = M / max(gain, 1e-8);
  let a = ms / max(focusJ, 1e-8);
  if (J < focusJ) {
    let b = 1.0-ms; let c = -J;
    let det = max(b*b - 4.0*a*c, 0.0);
    return -2.0*c / max(b+sqrt(det), 1e-8);
  }
  let b = -(1.0+ms+maxJ*a); let c = maxJ*ms+J;
  let det = max(b*b-4.0*a*c, 0.0);
  return -2.0*c / min(b-sqrt(det), -1e-8);
}
fn lineBoundaryM(axisJ: f32, slope: f32, invGamma: f32, maxJ: f32, maxM: f32, referenceJ: f32) -> f32 {
  let shifted = referenceJ * pow(max(axisJ / max(referenceJ, 1e-8), 1e-8), invGamma);
  return shifted * maxM / max(maxJ - slope*maxM, 1e-8);
}
fn gamutCompress(jmh: vec3<f32>) -> vec3<f32> {
  let J=jmh.x; let M=jmh.y; let h=wrapHue(jmh.z);
  if (J <= 0.0) { return vec3<f32>(0.0,0.0,h); }
  if (M < 0.0 || J > p.limitJMax) { return vec3<f32>(J,0.0,h); }
  let cusp = sampleGamutCusp(h);
  let cuspJ = cusp.y;
  let cuspM = cusp.z;
  let analyticalThreshold = mix(cuspJ,p.limitJMax,0.3);
  let focusJ = mix(cuspJ,p.midJ,min(1.0,1.3-cuspJ/max(p.limitJMax,1e-8)));
  var gain = p.limitJMax*p.focusDist;
  if (J > analyticalThreshold) {
    let adjust = (log(max((p.limitJMax-analyticalThreshold)/max(0.0001,p.limitJMax-J),1e-8)) / log(10.0));
    gain *= adjust*adjust+1.0;
  }
  let sourceIntersect = solveJIntersect(J,M,focusJ,p.limitJMax,gain);
  let direction = select(sourceIntersect,p.limitJMax-sourceIntersect,sourceIntersect>=focusJ);
  let slope = direction*(sourceIntersect-focusJ)/(max(focusJ,1e-8)*gain);
  let cuspIntersect = solveJIntersect(cuspJ,cuspM,focusJ,p.limitJMax,gain);
  let lowerM = lineBoundaryM(sourceIntersect,slope,p.lowerHullGammaInv,cuspJ,cuspM,cuspIntersect);
  let upperM = lineBoundaryM(p.limitJMax-sourceIntersect,-slope,sampleUpperHullGamma(h),p.limitJMax-cuspJ,cuspM,p.limitJMax-cuspIntersect);
  let gamutBoundaryM = smoothMinScaled(lowerM,upperM,cuspM);
  if (gamutBoundaryM <= 0.0) { return vec3<f32>(J,0.0,h); }
  let reachBoundaryM = lineBoundaryM(sourceIntersect,slope,p.modelGammaInv,p.limitJMax,sampleReachM(h),p.limitJMax);
  let mappedM = remapM(M,gamutBoundaryM,reachBoundaryM);
  return vec3<f32>(sourceIntersect+mappedM*slope,mappedM,h);
}
fn aces2RenderingTransform(acesAP0: vec3<f32>) -> vec3<f32> {
  let ap1 = clamp(p.ap0ToAp1*acesAP0,vec3<f32>(0.0),vec3<f32>(p.tsForwardLimit));
  let ap0 = p.ap1ToAp0*ap1;
  let jmh = rgbToJMh(ap0,p.inputCam);
  let Y = achromaticJToY(jmh.x,p.inputCam);
  let toneY = toneScale(Y/REF_LUMINANCE);
  let toneJ = yToAchromaticJ(toneY,p.inputCam);
  var M = jmh.y;
  if (M != 0.0) {
    let nJ = clamp(toneJ/max(p.limitJMax,1e-8),0.0,1.0);
    let snJ = max(1.0-nJ,0.0);
    let norm = max(chromaNorm(jmh.z),1e-6);
    let limit = pow(nJ,p.modelGammaInv)*sampleReachM(jmh.z)/norm;
    let toeLimit = limit-0.001;
    let toeSat = snJ*p.sat;
    let toeThr = sqrt(nJ*nJ+p.satThr);
    let toeCompr = nJ*p.compr;
    M = M*pow(max(toneJ/max(jmh.x,1e-8),1e-8),p.modelGammaInv)/norm;
    M = limit-toe(limit-M,toeLimit,toeSat,toeThr);
    M = toe(M,limit,toeCompr,snJ)*norm;
  }
  let mapped = gamutCompress(vec3<f32>(toneJ,M,jmh.z));
  return jmhToRgb(mapped,p.limitCam);
}
// The Academy output-transform wrappers clamp the linear target-gamut RGB
// to the configured peak before display encoding. Neutral-white scaling is
// disabled because the limiting and encoding primaries are identical.
fn clampToPeak(linearLimitRgb: vec3<f32>) -> vec3<f32> {
  return clamp(linearLimitRgb,vec3<f32>(0.0),vec3<f32>(p.peakNits/REF_LUMINANCE));
}
fn srgbEncode(x: f32) -> f32 {
  let v=clamp(x,0.0,1.0);
  return select(1.055*pow(v,1.0/2.4)-0.055,12.92*v,v<=0.0031308);
}
fn pqEncodeNits(nits: f32) -> f32 {
  let m1=2610.0/16384.0; let m2=2523.0/32.0;
  let c1=3424.0/4096.0; let c2=2413.0/128.0; let c3=2392.0/128.0;
  let y=pow(clamp(nits/10000.0,0.0,1.0),m1);
  return pow((c1+c2*y)/(1.0+c3*y),m2);
}
fn displayEncode(linearLimitRgb: vec3<f32>) -> vec3<f32> {
  let displayLinear = max(p.displayRgbFromLimitRgb*linearLimitRgb,vec3<f32>(0.0));
  if (p.transfer==1u) {
    return vec3<f32>(pqEncodeNits(displayLinear.x*REF_LUMINANCE),
                     pqEncodeNits(displayLinear.y*REF_LUMINANCE),
                     pqEncodeNits(displayLinear.z*REF_LUMINANCE));
  }
  // Rec.709 SDR Academy ODT: BT.1886 inverse EOTF, gamma 2.4.
  return pow(clamp(displayLinear,vec3<f32>(0.0),vec3<f32>(1.0)),vec3<f32>(1.0/2.4));
}
@compute @workgroup_size(8,8,1)
fn aces2Output(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x>=p.width || gid.y>=p.height) { return; }
  let inputRGB = textureLoad(inputACES,vec2<i32>(gid.xy),0).rgb;
  // Academy Output Transform input is AP0. GGE's ACEScg working space is AP1.
  let acesAP0 = select(inputRGB,p.ap1ToAp0*inputRGB,p.inputIsAP1==1u);
  let rendered = aces2RenderingTransform(acesAP0);
  let peakClamped = clampToPeak(rendered);
  let encoded = displayEncode(peakClamped);
  textureStore(outputEncoded,vec2<i32>(gid.xy),vec4<f32>(encoded,1.0));
}
