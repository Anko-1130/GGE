struct Surface {
  positionValid: vec4<f32>,
  normalRoughness: vec4<f32>,
  albedoMetalness: vec4<f32>,
  viewDirectionPadding: vec4<f32>,
};
struct Parameters {
  width: u32,
  height: u32,
  frameIndex: u32,
  historyWeight: f32,
};
@group(0) @binding(0) var<storage, read> currentRadiance: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> historyRadiance: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> reprojectedPixels: array<u32>;
@group(0) @binding(3) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(4) var<storage, read_write> outputRadiance: array<vec4<f32>>;
@group(0) @binding(5) var<uniform> parameters: Parameters;
const INVALID_PIXEL: u32 = 0xffffffffu;
fn luminance(value: vec3<f32>) -> f32 {
  return dot(value, vec3<f32>(0.2126, 0.7152, 0.0722));
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let x = invocation.x;
  let y = invocation.y;
  if (x >= parameters.width || y >= parameters.height) { return; }
  let pixel = y * parameters.width + x;
  let current = currentRadiance[pixel];
  let surface = surfaces[pixel];
  if (surface.positionValid.w <= 0.0) {
    outputRadiance[pixel] = vec4<f32>(0.0);
    return;
  }
  var minimum = current.rgb;
  var maximum = current.rgb;
  for (var oy = -1; oy <= 1; oy += 1) {
    for (var ox = -1; ox <= 1; ox += 1) {
      let sx = clamp(i32(x) + ox, 0, i32(parameters.width) - 1);
      let sy = clamp(i32(y) + oy, 0, i32(parameters.height) - 1);
      let sampleIndex = u32(sy) * parameters.width + u32(sx);
      let sampleSurface = surfaces[sampleIndex];
      if (sampleSurface.positionValid.w <= 0.0 ||
          dot(normalize(surface.normalRoughness.xyz), normalize(sampleSurface.normalRoughness.xyz)) < 0.75 ||
          distance(surface.positionValid.xyz, sampleSurface.positionValid.xyz) >
            max(surface.normalRoughness.w, 0.05) * 0.2 + 0.01) { continue; }
      let value = currentRadiance[sampleIndex].rgb;
      minimum = min(minimum, value);
      maximum = max(maximum, value);
    }
  }
  let previousPixel = reprojectedPixels[pixel];
  var result = current.rgb;
  if (previousPixel != INVALID_PIXEL && previousPixel < arrayLength(&historyRadiance) &&
      parameters.frameIndex > 0u) {
    let history = clamp(historyRadiance[previousPixel].rgb, minimum, maximum);
    let normalAgreement = max(dot(normalize(surface.normalRoughness.xyz),
      normalize(surfaces[previousPixel].normalRoughness.xyz)), 0.0);
    let weight = clamp(parameters.historyWeight * normalAgreement, 0.0, 0.98);
    result = mix(current.rgb, history, weight);
  }
  outputRadiance[pixel] = vec4<f32>(max(result, vec3<f32>(0.0)), 1.0);
}
