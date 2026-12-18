// GGE GGX environment prefilter compute kernel.
// Input: linear HDR cube texture. Output: one roughness mip in a 2D-array cube-face atlas.
// For V=N (the environment prefilter convention), GGX VNDF reduces to the GGX NDF.
struct PrefilterParams {
  faceSize: u32,
  sampleCount: u32,
  mipLevel: u32,
  mipCount: u32,
  roughness: f32,
  sourceResolution: f32,
  sourceMaxMip: f32,
  _pad: f32,
};
@group(0) @binding(0) var sourceEnvironment: texture_cube<f32>;
@group(0) @binding(1) var sourceSampler: sampler;
@group(0) @binding(2) var outputAtlas: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(3) var<uniform> params: PrefilterParams;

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
fn faceDirection(face: u32, uv: vec2<f32>) -> vec3<f32> {
  let p = uv * 2.0 - vec2<f32>(1.0);
  switch face {
    case 0u: { return normalize(vec3<f32>( 1.0, -p.y, -p.x)); }
    case 1u: { return normalize(vec3<f32>(-1.0, -p.y,  p.x)); }
    case 2u: { return normalize(vec3<f32>( p.x,  1.0,  p.y)); }
    case 3u: { return normalize(vec3<f32>( p.x, -1.0, -p.y)); }
    case 4u: { return normalize(vec3<f32>( p.x, -p.y,  1.0)); }
    default: { return normalize(vec3<f32>(-p.x, -p.y, -1.0)); }
  }
}
fn tangentBasis(n: vec3<f32>) -> mat3x3<f32> {
  let up = select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(1.0, 0.0, 0.0), abs(n.z) > 0.999);
  let tangent = normalize(cross(up, n));
  let bitangent = cross(n, tangent);
  return mat3x3<f32>(tangent, bitangent, n);
}
fn importanceSampleGGX(xi: vec2<f32>, n: vec3<f32>, roughness: f32) -> vec3<f32> {
  let a = max(roughness * roughness, 1e-4);
  let phi = 2.0 * PI * xi.x;
  let cosTheta = sqrt((1.0 - xi.y) / max(1.0 + (a * a - 1.0) * xi.y, 1e-6));
  let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
  let h = vec3<f32>(cos(phi) * sinTheta, sin(phi) * sinTheta, cosTheta);
  return normalize(tangentBasis(n) * h);
}
@compute @workgroup_size(8, 8, 1)
fn prefilterGGX(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= params.faceSize || gid.y >= params.faceSize || gid.z >= 6u) { return; }
  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) / f32(params.faceSize);
  let n = faceDirection(gid.z, uv);
  let v = n;
  var sum = vec3<f32>(0.0);
  var weight = 0.0;
  let count = max(params.sampleCount, 1u);
  for (var i = 0u; i < count; i += 1u) {
    let h = importanceSampleGGX(hammersley(i, count), n, params.roughness);
    let l = normalize(2.0 * dot(v, h) * h - v);
    let noL = max(dot(n, l), 0.0);
    if (noL > 0.0) {
      sum += textureSampleLevel(sourceEnvironment, sourceSampler, l, 0.0).rgb * noL;
      weight += noL;
    }
  }
  let result = sum / max(weight, 1e-6);
  textureStore(outputAtlas, vec2<i32>(gid.xy), i32(gid.z), vec4<f32>(result, 1.0));
}
