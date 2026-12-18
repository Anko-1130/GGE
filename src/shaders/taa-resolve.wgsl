struct TemporalParameters {
  historyValid: u32,
  padding0: u32,
  padding1: u32,
  historyWeight: f32,
};

@group(0) @binding(0) var currentColor: texture_2d<f32>;
@group(0) @binding(1) var historyColor: texture_2d<f32>;
@group(0) @binding(2) var motionVectors: texture_2d<f32>;
@group(0) @binding(3) var resolvedColor: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var<uniform> parameters: TemporalParameters;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let size = textureDimensions(resolvedColor);
  if (global_id.x >= size.x || global_id.y >= size.y) {
    return;
  }

  let pixel = vec2<i32>(global_id.xy);
  let current = textureLoad(currentColor, pixel, 0);
  var neighborhoodMin = current.rgb;
  var neighborhoodMax = current.rgb;

  for (var y = -1; y <= 1; y += 1) {
    for (var x = -1; x <= 1; x += 1) {
      let sampleCoordinate = clamp(
        pixel + vec2<i32>(x, y),
        vec2<i32>(0, 0),
        vec2<i32>(size) - vec2<i32>(1, 1)
      );
      let neighborhood = textureLoad(currentColor, sampleCoordinate, 0).rgb;
      neighborhoodMin = min(neighborhoodMin, neighborhood);
      neighborhoodMax = max(neighborhoodMax, neighborhood);
    }
  }

  var historyWeight = 0.0;
  var history = current;
  if (parameters.historyValid != 0u) {
    let motion = textureLoad(motionVectors, pixel, 0).xy;
    let previousPixel = vec2<i32>(round(vec2<f32>(pixel) - motion));
    if (all(previousPixel >= vec2<i32>(0, 0)) && all(previousPixel < vec2<i32>(size))) {
      history = textureLoad(historyColor, previousPixel, 0);
      history.rgb = clamp(history.rgb, neighborhoodMin, neighborhoodMax);
      historyWeight = clamp(parameters.historyWeight, 0.0, 0.97);
    }
  }

  let result = mix(current.rgb, history.rgb, historyWeight);
  textureStore(resolvedColor, pixel, vec4<f32>(result, current.a));
}