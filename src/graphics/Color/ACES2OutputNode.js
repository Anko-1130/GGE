import { code, uniform, wgslFn } from "three/tsl";
import { generateACES2TargetParameters } from "./ACES2Parameters.js";

// Linear-sRGB D65 -> ACEScg/AP1 D60. This is the scene working-space conversion,
// not the ACES 2 rendering transform itself.
const SRGB_TO_AP1 = [
  0.6130974024, 0.3395231462, 0.0473794514,
  0.0701937225, 0.9163538778, 0.0134523997,
  0.0206155929, 0.1095697729, 0.8698146342
];

function f32(value) {
  if (!Number.isFinite(value)) throw new RangeError("ACES 2 WGSL constants must be finite.");
  let text = Math.fround(value).toPrecision(9).replace(/(\.\d*?[1-9])0+(e|$)/i, "$1$2");
  text = text.replace(/\.0+(e|$)/i, "$1");
  if (!/[.eE]/.test(text)) text += ".0";
  return text;
}

// ACES CTL matrices use row vectors. Their transpose is passed to WGSL so
// mat3x3 * vec3 is equivalent to the Academy row-vector multiplication.
function ctlMatrix(values) {
  if (!Array.isArray(values) || values.length !== 9) throw new TypeError("Expected a 3x3 ACES matrix.");
  return `mat3x3<f32>(
    vec3<f32>(${values.slice(0,3).map(f32).join(",")}),
    vec3<f32>(${values.slice(3,6).map(f32).join(",")}),
    vec3<f32>(${values.slice(6,9).map(f32).join(",")})
  )`;
}

// The sRGB conversion matrix is already expressed for column-vector WGSL use.
function columnMatrix(values) {
  return `mat3x3<f32>(
    vec3<f32>(${[values[0],values[3],values[6]].map(f32).join(",")}),
    vec3<f32>(${[values[1],values[4],values[7]].map(f32).join(",")}),
    vec3<f32>(${[values[2],values[5],values[8]].map(f32).join(",")})
  )`;
}

function jmhStruct(params) {
  return `JMhParams(
    ${ctlMatrix(params.rgbToCam)},
    ${ctlMatrix(params.camToRgb)},
    ${ctlMatrix(params.coneToAab)},
    ${ctlMatrix(params.aabToCone)},
    ${f32(params.fln)}, ${f32(params.cz)}, ${f32(params.invCz)},
    ${f32(params.awJ)}, ${f32(params.invAwJ)}
  )`;
}

function buildAcademyWGSL(p) {
  const cusp = p.cuspTable.map(([J,M,h]) =>
    `vec3<f32>(${f32(h)},${f32(J)},${f32(M)})`).join(",\n");
  const reach = p.reachM.map(f32).join(",");
  const upper = p.upperGamma.map(f32).join(",");
  const ts = p.toneScale;
  const c = p.chroma;
  const g = p.gamut;

  return `
// ACES 2 / Academy Output Transform math. Source equations:
// aces-aswf/aces-core, Lib.Academy.OutputTransform.ctl and Tonescale.ctl.
struct JMhParams {
  rgbToCam: mat3x3<f32>,
  camToRgb: mat3x3<f32>,
  coneToAab: mat3x3<f32>,
  aabToCone: mat3x3<f32>,
  fln: f32,
  cz: f32,
  invCz: f32,
  awJ: f32,
  invAwJ: f32,
};

const PI: f32 = 3.141592653589793;
const REF_LUMINANCE: f32 = 100.0;
const CAM_NL_OFFSET: f32 = 27.13;
const INPUT_CAM: JMhParams = ${jmhStruct(p.jmh.input)};
const LIMIT_CAM: JMhParams = ${jmhStruct(p.jmh.limit)};
const AP0_TO_AP1: mat3x3<f32> = ${ctlMatrix(p.matrices.ap0ToAp1)};
const AP1_TO_AP0: mat3x3<f32> = ${ctlMatrix(p.matrices.ap1ToAp0)};
const SRGB_TO_AP1: mat3x3<f32> = ${columnMatrix(SRGB_TO_AP1)};
const PEAK_NITS: f32 = ${f32(p.target.peakLuminance)};
const USE_PQ: bool = ${p.target.eotf === "PQ" ? "true" : "false"};
const TS_G: f32 = ${f32(ts.g)};
const TS_T1: f32 = ${f32(ts.t1)};
const TS_S2: f32 = ${f32(ts.s2)};
const TS_M2: f32 = ${f32(ts.m2)};
const TS_NR: f32 = ${f32(ts.nr)};
const TS_FORWARD_LIMIT: f32 = ${f32(ts.forwardLimit)};
const LIMIT_J_MAX: f32 = ${f32(p.limitJMax)};
const MODEL_GAMMA_INV: f32 = ${f32(p.modelGammaInv)};
const CHROMA_SAT: f32 = ${f32(c.sat)};
const CHROMA_SAT_THR: f32 = ${f32(c.satThr)};
const CHROMA_COMPR: f32 = ${f32(c.compr)};
const CHROMA_SCALE: f32 = ${f32(c.chromaScale)};
const MID_J: f32 = ${f32(g.midJ)};
const FOCUS_DIST: f32 = ${f32(g.focusDist)};
const LOWER_HULL_GAMMA_INV: f32 = ${f32(g.lowerHullGammaInv)};
const CUSP_TABLE: array<vec3<f32>, 362> = array<vec3<f32>, 362>(
  ${cusp}
);
const REACH_M_TABLE: array<f32, 362> = array<f32, 362>(${reach});
const UPPER_HULL_GAMMA_TABLE: array<f32, 362> = array<f32, 362>(${upper});

fn wrapHue(h: f32) -> f32 { return h - floor(h / 360.0) * 360.0; }
fn postFwd(x: f32) -> f32 {
  let q = pow(abs(x), 0.42);
  return sign(x) * q / (CAM_NL_OFFSET + q);
}
fn postInv(x: f32) -> f32 {
  let a = min(abs(x), 0.99);
  return sign(x) * pow((CAM_NL_OFFSET * a) / max(1.0 - a, 1e-12), 1.0 / 0.42);
}
fn rgbToJMh(rgb: vec3<f32>, c: JMhParams) -> vec3<f32> {
  let lms = c.rgbToCam * rgb;
  let compressed = vec3<f32>(postFwd(lms.x), postFwd(lms.y), postFwd(lms.z));
  let aab = c.coneToAab * compressed;
  if (aab.x <= 0.0) { return vec3<f32>(0.0); }
  return vec3<f32>(
    100.0 * pow(aab.x, c.cz),
    length(aab.yz),
    wrapHue(atan2(aab.z, aab.y) * (180.0 / PI))
  );
}
fn jmhToRgb(jmh: vec3<f32>, c: JMhParams) -> vec3<f32> {
  let hr = jmh.z * (PI / 180.0);
  let aab = vec3<f32>(
    pow(max(jmh.x * 0.01, 0.0), c.invCz),
    jmh.y * cos(hr),
    jmh.y * sin(hr)
  );
  let cone = c.aabToCone * aab;
  let lms = vec3<f32>(postInv(cone.x), postInv(cone.y), postInv(cone.z));
  return c.camToRgb * lms;
}
fn achromaticJToY(J: f32, c: JMhParams) -> f32 {
  let A = pow(abs(J) * 0.01, c.invCz);
  let Ra = c.awJ * A;
  let flY = CAM_NL_OFFSET * min(Ra, 0.99) / max(1.0 - min(Ra, 0.99), 1e-12);
  return pow(max(flY, 0.0), 1.0 / 0.42) / c.fln;
}
fn yToAchromaticJ(Y: f32, c: JMhParams) -> f32 {
  let A = postFwd(abs(Y) * c.fln) * c.invAwJ;
  return sign(Y) * 100.0 * pow(max(A, 0.0), c.cz);
}
fn toneScale(x: f32) -> f32 {
  let f = TS_M2 * pow(max(0.0, x) / max(x + TS_S2, 1e-12), TS_G);
  let h = max(f * f / max(f + TS_T1, 1e-12), 0.0);
  return h * TS_NR;
}
fn toe(x: f32, limit: f32, k1in: f32, k2in: f32) -> f32 {
  if (x > limit) { return x; }
  let k2 = max(k2in, 0.001);
  let k1 = sqrt(k1in * k1in + k2 * k2);
  let k3 = (limit + k1) / max(limit + k2, 1e-12);
  let minusB = k3 * x - k1;
  let minusC = k2 * k3 * x;
  return 0.5 * (minusB + sqrt(max(minusB * minusB + 4.0 * minusC, 0.0)));
}
fn chromaNorm(h: f32) -> f32 {
  let r = h * PI / 180.0;
  let a = cos(r); let b = sin(r);
  let c2 = a*a - b*b; let s2 = 2.0*a*b;
  let c3 = 4.0*a*a*a - 3.0*a; let s3 = 3.0*b - 4.0*b*b*b;
  return (11.34072*a + 16.46899*c2 + 7.88380*c3 + 14.66441*b - 6.37224*s2 + 9.19364*s3 + 77.12896) * CHROMA_SCALE;
}
fn cuspUpperIndex(h: f32) -> u32 {
  let wrapped = wrapHue(h);
  var lo = 0u; var hi = 361u;
  for (var iteration = 0u; iteration < 10u; iteration += 1u) {
    if (lo + 1u >= hi) { break; }
    let mid = (lo + hi) / 2u;
    if (wrapped > CUSP_TABLE[mid].x) { lo = mid; } else { hi = mid; }
  }
  return hi;
}
fn sampleGamutCusp(h: f32) -> vec2<f32> {
  let wrapped = wrapHue(h);
  let hi = cuspUpperIndex(h);
  let a = CUSP_TABLE[hi - 1u];
  let b = CUSP_TABLE[hi];
  let t = (wrapped - a.x) / max(b.x - a.x, 1e-12);
  return vec2<f32>(mix(a.y,b.y,t), mix(a.z,b.z,t));
}
fn sampleReachM(h: f32) -> f32 {
  let wrapped = wrapHue(h);
  let index = u32(floor(wrapped));
  let t = wrapped - f32(index);
  return mix(REACH_M_TABLE[index + 1u], REACH_M_TABLE[index + 2u], t);
}
// Upper Hull Gamma is generated at the same non-uniform Cusp hue samples.
// Academy init_HueDependentGamutParams locates both values with TABLE_hues.
fn sampleUpperHullGamma(h: f32) -> f32 {
  let wrapped = wrapHue(h);
  let hi = cuspUpperIndex(h);
  let a = CUSP_TABLE[hi - 1u];
  let b = CUSP_TABLE[hi];
  let t = (wrapped - a.x) / max(b.x - a.x, 1e-12);
  return mix(UPPER_HULL_GAMMA_TABLE[hi - 1u], UPPER_HULL_GAMMA_TABLE[hi], t);
}
fn remapReinhard(scale: f32, nd: f32) -> f32 { return scale * nd / max(1.0 + nd, 1e-12); }
fn smoothMinScaled(a: f32, b: f32, reference: f32) -> f32 {
  let s = 0.12 * reference;
  let h = max(s - abs(a-b), 0.0) / max(s, 1e-12);
  return min(a,b) - h*h*h*s/6.0;
}
fn solveJIntersect(J: f32, M: f32, focusJ: f32, maxJ: f32, gain: f32) -> f32 {
  let ms = M / gain;
  let a = ms / focusJ;
  if (J < focusJ) {
    let b = 1.0-ms; let c = -J;
    let det = max(b*b - 4.0*a*c, 0.0);
    return -2.0*c / (b+sqrt(det));
  }
  let b = -(1.0+ms+maxJ*a); let c = maxJ*ms+J;
  let det = max(b*b-4.0*a*c, 0.0);
  return -2.0*c / (b-sqrt(det));
}
fn lineBoundaryM(axisJ: f32, slope: f32, invGamma: f32, maxJ: f32, maxM: f32, referenceJ: f32) -> f32 {
  let shifted = referenceJ * pow(max(axisJ / referenceJ, 1e-12), invGamma);
  return shifted * maxM / (maxJ - slope*maxM);
}
fn gamutBoundaryM(cusp: vec2<f32>, topInv: f32, source: f32, slope: f32, cuspIntersect: f32) -> f32 {
  let lower = lineBoundaryM(source,slope,LOWER_HULL_GAMMA_INV,cusp.x,cusp.y,cuspIntersect);
  let upper = lineBoundaryM(LIMIT_J_MAX-source,-slope,topInv,LIMIT_J_MAX-cusp.x,cusp.y,LIMIT_J_MAX-cuspIntersect);
  return smoothMinScaled(lower,upper,cusp.y);
}
fn focusGain(J: f32, threshold: f32) -> f32 {
  var gain = LIMIT_J_MAX * FOCUS_DIST;
  if (J > threshold) {
    let a = log(max((LIMIT_J_MAX-threshold)/max(0.0001,LIMIT_J_MAX-J),1e-12))/log(10.0);
    gain *= a*a + 1.0;
  }
  return gain;
}
fn gamutCompress(jmh: vec3<f32>) -> vec3<f32> {
  let J = jmh.x; let M = jmh.y; let h = wrapHue(jmh.z);
  if (J <= 0.0) { return vec3<f32>(0.0,0.0,h); }
  if (M < 0.0 || J > LIMIT_J_MAX) { return vec3<f32>(J,0.0,h); }
  let cusp = sampleGamutCusp(h);
  let threshold = mix(cusp.x,LIMIT_J_MAX,0.3);
  let focusJ = mix(cusp.x,MID_J,min(1.0,1.3-cusp.x/LIMIT_J_MAX));
  let gain = focusGain(J,threshold);
  let sourceIntersect = solveJIntersect(J,M,focusJ,LIMIT_J_MAX,gain);
  let direction = select(LIMIT_J_MAX-sourceIntersect,sourceIntersect,sourceIntersect<focusJ);
  let slope = direction*(sourceIntersect-focusJ)/(focusJ*gain);
  let cuspIntersect = solveJIntersect(cusp.x,cusp.y,focusJ,LIMIT_J_MAX,gain);
  let boundary = gamutBoundaryM(cusp,sampleUpperHullGamma(h),sourceIntersect,slope,cuspIntersect);
  if (boundary <= 0.0) { return vec3<f32>(J,0.0,h); }
  let reachBoundary = lineBoundaryM(sourceIntersect,slope,MODEL_GAMMA_INV,LIMIT_J_MAX,sampleReachM(h),LIMIT_J_MAX);
  let ratio = boundary / reachBoundary;
  let proportion = max(ratio,0.75);
  let thresholdM = proportion*boundary;
  var mappedM = M;
  if (M > thresholdM && proportion < 1.0) {
    let gamutOffset = boundary-thresholdM;
    let reachOffset = reachBoundary-thresholdM;
    let scale = reachOffset / ((reachOffset/gamutOffset)-1.0);
    mappedM = thresholdM + remapReinhard(scale,(M-thresholdM)/scale);
  }
  return vec3<f32>(sourceIntersect+mappedM*slope,mappedM,h);
}
fn chromaCompress(jmh: vec3<f32>, toneJ: f32) -> vec3<f32> {
  var M = jmh.y;
  if (M != 0.0) {
    let nJ = toneJ/LIMIT_J_MAX;
    let snJ = max(0.0,1.0-nJ);
    let norm = chromaNorm(jmh.z);
    let limit = pow(nJ,MODEL_GAMMA_INV)*sampleReachM(jmh.z)/norm;
    let toeLimit = limit-0.001;
    let toeSat = snJ*CHROMA_SAT;
    let toeThreshold = sqrt(nJ*nJ+CHROMA_SAT_THR);
    let toeCompr = nJ*CHROMA_COMPR;
    M = M*pow(toneJ/max(jmh.x,1e-12),MODEL_GAMMA_INV)/norm;
    M = limit-toe(limit-M,toeLimit,toeSat,toeThreshold);
    M = toe(M,limit,toeCompr,snJ)*norm;
  }
  return vec3<f32>(toneJ,M,jmh.z);
}
fn aces2RenderingTransform(acesAP0: vec3<f32>) -> vec3<f32> {
  let ap1 = clamp(AP0_TO_AP1*acesAP0,vec3<f32>(0.0),vec3<f32>(TS_FORWARD_LIMIT));
  let ap0 = AP1_TO_AP0*ap1;
  let jmh = rgbToJMh(ap0,INPUT_CAM);
  let Y = achromaticJToY(jmh.x,INPUT_CAM);
  let toneY = toneScale(Y/REF_LUMINANCE);
  // tonescale_fwd returns absolute cd/m^2; do not multiply by 100 again.
  let toneJ = yToAchromaticJ(toneY,INPUT_CAM);
  let toneMapped = chromaCompress(jmh,toneJ);
  let gamutMapped = gamutCompress(toneMapped);
  return jmhToRgb(gamutMapped,LIMIT_CAM);
}
fn srgbEncode(x: f32) -> f32 {
  let v = clamp(x,0.0,1.0);
  return select(1.055*pow(v,1.0/2.4)-0.055,12.92*v,v<=0.0031308);
}
fn pqEncodeNits(nits: f32) -> f32 {
  let m1=2610.0/16384.0; let m2=2523.0/32.0;
  let c1=3424.0/4096.0; let c2=2413.0/128.0; let c3=2392.0/128.0;
  let y=pow(clamp(nits/10000.0,0.0,1.0),m1);
  return pow((c1+c2*y)/(1.0+c3*y),m2);
}
fn bt1886Encode(x: f32) -> f32 {
  return pow(clamp(x,0.0,1.0),1.0/2.4);
}
fn displayEncode(linearLimitRgb: vec3<f32>) -> vec3<f32> {
  if (USE_PQ) {
    return vec3<f32>(
      pqEncodeNits(linearLimitRgb.x*REF_LUMINANCE),
      pqEncodeNits(linearLimitRgb.y*REF_LUMINANCE),
      pqEncodeNits(linearLimitRgb.z*REF_LUMINANCE)
    );
  }
  // Academy Rec.709 100-nit ODT uses the BT.1886 inverse EOTF (gamma 2.4),
  // not the sRGB transfer function.
  return vec3<f32>(bt1886Encode(linearLimitRgb.x),bt1886Encode(linearLimitRgb.y),bt1886Encode(linearLimitRgb.z));
}
`;
}

export function createACES2OutputNode(inputColorNode, { target = "rec709", exposure = 1 } = {}) {
  if (!inputColorNode) throw new TypeError("ACES 2 output requires a scene-color node.");
  if (!Number.isFinite(exposure) || exposure < 0.01 || exposure > 32) {
    throw new RangeError("ACES 2 exposure must be finite and in [0.01, 32].");
  }
  const parameters = generateACES2TargetParameters(target);
  const include = code(buildAcademyWGSL(parameters), [], "wgsl");
  const transform = wgslFn(`
    fn aces2Output(inputColor: vec4<f32>, exposure: f32) -> vec4<f32> {
      let sceneLinearSRGB = inputColor.rgb * exposure;
      let sceneAP1 = SRGB_TO_AP1 * sceneLinearSRGB;
      let sceneAP0 = AP1_TO_AP0 * sceneAP1;
      let outputLinear = aces2RenderingTransform(sceneAP0);
      // Academy's output-transform wrappers clamp the linear limiting-gamut
      // RGB to the configured peak before applying the display EOTF.
      let peakClamped = clamp(outputLinear,vec3<f32>(0.0),vec3<f32>(PEAK_NITS/REF_LUMINANCE));
      let encoded = displayEncode(peakClamped);
      return vec4<f32>(encoded,inputColor.a);
    }`, [include]);
  const exposureUniform = uniform(exposure);
  const outputNode = transform(inputColorNode, exposureUniform);
  return { outputNode, exposureUniform, parameters };
}
