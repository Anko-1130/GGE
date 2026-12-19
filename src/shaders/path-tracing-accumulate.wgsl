struct Parameters {
  width: u32,
  height: u32,
  sampleCount: u32,
  padding: u32,
};

@group(0) @binding(0) var<storage, read> currentSample: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> previousAverage: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> nextAverage: array<vec4<f32>>;
@group(0) @binding(3) var outputTexture: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var<uniform> parameters: Parameters;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let x = invocation.x;
  let y = invocation.y;
  if (x >= parameters.width || y >= parameters.height) return;
  let index = y * parameters.width + x;
  let sample = currentSample[index].rgb;
  let previous = previousAverage[index].rgb;
  let count = f32(parameters.sampleCount);
  let average = (previous * count + sample) / (count + 1.0);
  nextAverage[index] = vec4<f32>(average, 1.0);
  textureStore(outputTexture, vec2<i32>(i32(x), i32(y)), vec4<f32>(average, 1.0));
}
