struct Ray {
  origin: vec3<f32>,
  tMin: f32,
  direction: vec3<f32>,
  tMax: f32,
};

struct Parameters {
  width: u32,
  height: u32,
  frameIndex: u32,
  perspective: u32,
  cameraPosition: vec4<f32>,
  inverseProjection: mat4x4<f32>,
  cameraWorld: mat4x4<f32>,
};

@group(0) @binding(0) var<storage, read_write> primaryRays: array<Ray>;
@group(0) @binding(1) var<uniform> parameters: Parameters;

fn hash32(input: u32) -> u32 {
  var value = input;
  value ^= value >> 16u;
  value *= 0x7feb352du;
  value ^= value >> 15u;
  value *= 0x846ca68bu;
  value ^= value >> 16u;
  return value;
}

fn random01(seed: u32) -> f32 {
  return f32(hash32(seed) >> 8u) * (1.0 / 16777216.0);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixel = invocation.x;
  let pixelCount = parameters.width * parameters.height;
  if (pixel >= pixelCount || pixel >= arrayLength(&primaryRays)) return;
  let x = pixel % parameters.width;
  let y = pixel / parameters.width;
  let seed = pixel ^ parameters.frameIndex * 0x9e3779b9u;
  let jitter = vec2<f32>(random01(seed), random01(seed ^ 0xa511e9b3u));
  let uv = (vec2<f32>(f32(x), f32(y)) + jitter) /
    vec2<f32>(f32(parameters.width), f32(parameters.height));
  let ndc = vec2<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let clipDepth = select(0.0, 1.0, parameters.perspective != 0u);
  let homogeneousView = parameters.inverseProjection * vec4<f32>(ndc, clipDepth, 1.0);
  let viewPosition = homogeneousView.xyz / max(abs(homogeneousView.w), 1e-8) *
    sign(homogeneousView.w);

  var origin = parameters.cameraPosition.xyz;
  var direction = normalize((parameters.cameraWorld * vec4<f32>(viewPosition, 0.0)).xyz);
  if (parameters.perspective == 0u) {
    origin = (parameters.cameraWorld * vec4<f32>(viewPosition, 1.0)).xyz;
    direction = normalize((parameters.cameraWorld * vec4<f32>(0.0, 0.0, -1.0, 0.0)).xyz);
  }
  primaryRays[pixel] = Ray(origin, 1e-4, direction, 1e30);
}
