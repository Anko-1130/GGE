@group(0) @binding(0) var sourceLevel: texture_2d<f32>;
@group(0) @binding(1) var destination: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let destinationSize = textureDimensions(destination);
  if (global_id.x >= destinationSize.x || global_id.y >= destinationSize.y) {
    return;
  }

  let sourceSize = textureDimensions(sourceLevel);
  let base = global_id.xy * 2u;
  var farthestOccluderDepth = 0.0;

  for (var y = 0u; y < 3u; y += 1u) {
    for (var x = 0u; x < 3u; x += 1u) {
      let lastX = global_id.x == destinationSize.x - 1u;
      let lastY = global_id.y == destinationSize.y - 1u;
      let includeExtraX = x == 2u && lastX && (sourceSize.x % 2u) == 1u;
      let includeExtraY = y == 2u && lastY && (sourceSize.y % 2u) == 1u;
      let includeX = x < 2u || includeExtraX;
      let includeY = y < 2u || includeExtraY;
      let coordinate = base + vec2<u32>(x, y);
      if (includeX && includeY && all(coordinate < sourceSize)) {
        let depth = textureLoad(sourceLevel, vec2<i32>(coordinate), 0).x;
        farthestOccluderDepth = max(farthestOccluderDepth, depth);
      }
    }
  }

  textureStore(destination, vec2<i32>(global_id.xy), vec4<f32>(farthestOccluderDepth, 0.0, 0.0, 1.0));
}