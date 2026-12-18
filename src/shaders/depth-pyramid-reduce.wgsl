@group(0) @binding(0) var sourceLevel: texture_2d<f32>;
@group(0) @binding(1) var destination: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let destinationSize = textureDimensions(destination);
  if (global_id.x >= destinationSize.x || global_id.y >= destinationSize.y) {
    return;
  }

  let sourceSize = textureDimensions(sourceLevel);
  let base = vec2<i32>(global_id.xy * 2u);
  let maximum = vec2<i32>(sourceSize) - vec2<i32>(1, 1);
  let p00 = min(base, maximum);
  let p10 = min(base + vec2<i32>(1, 0), maximum);
  let p01 = min(base + vec2<i32>(0, 1), maximum);
  let p11 = min(base + vec2<i32>(1, 1), maximum);

  let d0 = textureLoad(sourceLevel, p00, 0).x;
  let d1 = textureLoad(sourceLevel, p10, 0).x;
  let d2 = textureLoad(sourceLevel, p01, 0).x;
  let d3 = textureLoad(sourceLevel, p11, 0).x;
  let farthestOccluderDepth = max(max(d0, d1), max(d2, d3));
  textureStore(destination, vec2<i32>(global_id.xy), vec4<f32>(farthestOccluderDepth, 0.0, 0.0, 1.0));
}