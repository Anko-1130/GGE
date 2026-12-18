struct BlurConfiguration {
  width: u32,
  height: u32,
  radius: u32,
  padding: u32,
};

@group(0) @binding(0) var sourceMoments: texture_2d<f32>;
@group(0) @binding(1) var destinationMoments: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<storage, read> kernelWeights: array<f32>;
@group(0) @binding(3) var<uniform> configuration: BlurConfiguration;

fn blurAt(coordinate: vec2<i32>, axis: vec2<i32>) -> vec4<f32> {
  let maximum = vec2<i32>(i32(configuration.width) - 1, i32(configuration.height) - 1);
  var accumulated = vec4<f32>(0.0);
  var weightSum = 0.0;
  for (var offset = -7; offset <= 7; offset += 1) {
    if (abs(offset) > i32(configuration.radius)) {
      continue;
    }
    let sampleCoordinate = clamp(coordinate + axis * offset, vec2<i32>(0, 0), maximum);
    let weight = kernelWeights[u32(offset + 7)];
    accumulated += textureLoad(sourceMoments, sampleCoordinate, 0) * weight;
    weightSum += weight;
  }
  return accumulated / max(weightSum, 0.000001);
}

@compute @workgroup_size(8, 8)
fn blurHorizontal(@builtin(global_invocation_id) global_id: vec3<u32>) {
  if (global_id.x >= configuration.width || global_id.y >= configuration.height) {
    return;
  }
  let value = blurAt(vec2<i32>(global_id.xy), vec2<i32>(1, 0));
  textureStore(destinationMoments, vec2<i32>(global_id.xy), value);
}

@compute @workgroup_size(8, 8)
fn blurVertical(@builtin(global_invocation_id) global_id: vec3<u32>) {
  if (global_id.x >= configuration.width || global_id.y >= configuration.height) {
    return;
  }
  let value = blurAt(vec2<i32>(global_id.xy), vec2<i32>(0, 1));
  textureStore(destinationMoments, vec2<i32>(global_id.xy), value);
}