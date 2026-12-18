// GGE split-sum GGX BRDF integration LUT compute kernel.
// LUT coordinates: x=NdotV, y=perceptual roughness. Output: (A, B).
struct BRDFParams {
  width: u32,
  height: u32,
  sampleCount: u32,
  _pad: u32,
};
@group(0) @binding(0) var brdfLUT: texture_storage_2d<rg16float, write>;
@group(0) @binding(1) var<uniform> params: BRDFParams;
const PI: f32 = 3.141592653589793;
fn radicalInverseVdC(inputBits: u32) -> f32 {
  var bits = inputBits;
  bits = (bits << 16u) | (bits >> 16u);
  bits = ((bits & 0x55555555u) << 1u) | ((bits & 0xAAAAAAAAu) >> 1u);
  bits = ((bits & 0x33333333u) << 2u) | ((bits & 0xCCCCCCCCu) >> 2u);
  bits = ((bits & 0x0F0F0F0Fu) << 4u) | ((bits & 0xF0F0F0F0u) >> 4u);
  bits = ((bits & 0x00FF00FFu) << 8u) | ((bits & 0xFF00FF00u) >> 8u);
  return f32(bits) * 2.3283064365386963e-10;
}
fn hammersley(i: u32, count: u32) -> vec2<f32> {
  return vec2<f32>(f32(i) / f32(count), radicalInverseVdC(i));
}
fn importanceSampleGGX(xi: vec2<f32>, roughness: f32) -> vec3<f32> {
  let a = max(roughness * roughness, 1e-4);
  let phi = 2.0 * PI * xi.x;
  let cosTheta = sqrt((1.0 - xi.y) / max(1.0 + (a * a - 1.0) * xi.y, 1e-6));
  let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
  return vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
}
fn smithG1(noX: f32, alpha: f32) -> f32 {
  let a2 = alpha * alpha;
  return (2.0 * noX) / max(noX + sqrt(a2 + (1.0 - a2) * noX * noX), 1e-6);
}
@compute @workgroup_size(8, 8, 1)
fn integrateBRDF(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.width || gid.y >= params.height) { return; }
  let noV = max((f32(gid.x) + 0.5) / f32(params.width), 1e-4);
  let roughness = (f32(gid.y) + 0.5) / f32(params.height);
  let alpha = max(roughness * roughness, 1e-4);
  let v = vec3<f32>(sqrt(max(1.0 - noV * noV, 0.0)), 0.0, noV);
  var A = 0.0;
  var B = 0.0;
  let count = max(params.sampleCount, 1u);
  for (var i = 0u; i < count; i += 1u) {
    let h = importanceSampleGGX(hammersley(i, count), roughness);
    let voH = max(dot(v, h), 0.0);
    let l = 2.0 * voH * h - v;
    let noL = max(l.z, 0.0);
    let noH = max(h.z, 0.0);
    if (noL > 0.0 && noH > 0.0 && voH > 0.0) {
      let visibility = smithG1(noV, alpha) * smithG1(noL, alpha) * voH /
        max(noH * noV, 1e-6);
      let fresnel = pow(1.0 - voH, 5.0);
      A += (1.0 - fresnel) * visibility;
      B += fresnel * visibility;
    }
  }
  let result = vec2<f32>(A, B) / f32(count);
  textureStore(brdfLUT, vec2<i32>(gid.xy), vec4<f32>(result, 0.0, 1.0));
}
