@group(0) @binding(0) var sourceDepth: texture_depth_2d;
@group(0) @binding(1) var destination: texture_storage_2d<r32float, write>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let destinationSize = textureDimensions(destination);
  if (global_id.x >= destinationSize.x || global_id.y >= destinationSize.y) {
    return;
  }
  let coordinate = vec2<i32>(global_id.xy);
  let depth = textureLoad(sourceDepth, coordinate, 0);
  textureStore(destination, coordinate, vec4<f32>(depth, 0.0, 0.0, 1.0));
}