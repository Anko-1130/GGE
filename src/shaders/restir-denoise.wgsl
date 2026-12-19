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
@group(0) @binding(4) var<storage, read_write> denoisedRadiance: array<vec4<f32>>;
@group(0) @binding(5) var<uniform> parameters: Parameters;

const INVALID_PIXEL: u32 = 0xffffffffu;

fn luminance(color: vec3<f32>) -> f32 {
  return dot(color, vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn clampHistoryToNeighborhood(pixel: u32, current: vec3<f32>) -> vec3<f32> {
  let x = pixel % parameters.width;
  let y = pixel / parameters.width;
  var minimum = vec3<f32>(1e30);
  var maximum = vec3<f32>(-1e30);
  for (var oy = -1; oy <= 1; oy += 1) {
    for (var ox = -1; ox <= 1; ox += 1) {
      let sampleX = clamp(i32(x) + ox, 0, i32(parameters.width) - 1);
      let sampleY = clamp(i32(y) + oy, 0, i32(parameters.height) - 1);
      let sampleIndex = u32(sampleY) * parameters.width + u32(sampleX);
      let color = currentRadiance[sampleIndex].rgb;
      minimum = min(minimum, color);
      maximum = max(maximum, color);
    }
  }
  let expansion = max((maximum - minimum) * 0.1, vec3<f32>(0.002));
  return clamp(current, minimum - expansion, maximum + expansion);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let x = invocation.x;
  let y = invocation.y;
  if (x >= parameters.width || y >= parameters.height) return;
  let pixel = y * parameters.width + x;
  let centerSurface = surfaces[pixel];
  let centerCurrent = currentRadiance[pixel].rgb;
  if (centerSurface.positionValid.w <= 0.0) {
    denoisedRadiance[pixel] = vec4<f32>(centerCurrent, 1.0);
    return;
  }

  var temporal = centerCurrent;
  let previousPixel = reprojectedPixels[pixel];
  if (previousPixel != INVALID_PIXEL && previousPixel < arrayLength(&historyRadiance)) {
    let old = clampHistoryToNeighborhood(pixel, historyRadiance[previousPixel].rgb);
    let historyWeight = clamp(parameters.historyWeight, 0.0, 0.98);
    temporal = mix(centerCurrent, old, historyWeight);
  }

  let centerNormal = normalize(centerSurface.normalRoughness.xyz);
  let centerPosition = centerSurface.positionValid.xyz;
  let centerAlbedo = centerSurface.albedoMetalness.rgb;
  var sum = temporal * 1.5;
  var totalWeight = 1.5;
  for (var oy = -2; oy <= 2; oy += 1) {
    for (var ox = -2; ox <= 2; ox += 1) {
      if (ox == 0 && oy == 0) continue;
      let sampleX = clamp(i32(x) + ox, 0, i32(parameters.width) - 1);
      let sampleY = clamp(i32(y) + oy, 0, i32(parameters.height) - 1);
      let sampleIndex = u32(sampleY) * parameters.width + u32(sampleX);
      let sampleSurface = surfaces[sampleIndex];
      if (sampleSurface.positionValid.w <= 0.0) continue;
      let normalWeight = pow(max(dot(centerNormal, normalize(sampleSurface.normalRoughness.xyz)), 0.0), 24.0);
      let positionDelta = length(centerPosition - sampleSurface.positionValid.xyz);
      let positionScale = max(length(centerPosition) * 0.002, 0.002);
      let depthWeight = exp(-positionDelta / positionScale);
      let albedoWeight = exp(-length(centerAlbedo - sampleSurface.albedoMetalness.rgb) * 3.0);
      let spatialWeight = exp(-f32(ox * ox + oy * oy) * 0.22);
      let weight = normalWeight * depthWeight * albedoWeight * spatialWeight;
      if (weight <= 1e-6) continue;
      let sampleColor = currentRadiance[sampleIndex].rgb;
      sum += sampleColor * weight;
      totalWeight += weight;
    }
  }
  let filtered = sum / max(totalWeight, 1e-6);
  denoisedRadiance[pixel] = vec4<f32>(filtered, 1.0);
}
