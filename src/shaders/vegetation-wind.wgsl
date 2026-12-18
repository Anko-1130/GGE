struct WindParameters {
  time: f32,
  strength: f32,
  speed: f32,
  spatial_frequency: f32,
  direction: vec2<f32>,
  padding: vec2<f32>,
};

@group(0) @binding(0) var<storage, read> rest_positions: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> deformed_positions: array<vec4<f32>>;
@group(0) @binding(2) var<uniform> wind: WindParameters;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let index = global_id.x;
  if (index >= arrayLength(&rest_positions)) {
    return;
  }

  let rest = rest_positions[index];
  let height_weight = clamp(rest.y, 0.0, 1.0);
  let phase = dot(rest.xz, wind.direction) * wind.spatial_frequency - wind.time * wind.speed;
  let gust = sin(phase) * 0.65 + sin(phase * 0.43 + 1.7) * 0.35;
  let bend = gust * wind.strength * height_weight;
  deformed_positions[index] = vec4<f32>(
    rest.x + wind.direction.x * bend,
    rest.y,
    rest.z + wind.direction.y * bend,
    rest.w
  );
}