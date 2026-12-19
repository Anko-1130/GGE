struct AiryKernelRecord {
  offsetX: f32,
  offsetY: f32,
  redWeight: f32,
  greenWeight: f32,
  blueWeight: f32,
  padding: f32,
};

struct Parameters {
  width: u32,
  height: u32,
  kernelCount: u32,
  kernelRadius: u32,
};

@group(0) @binding(0) var sourceColor: texture_2d<f32>;
@group(0) @binding(1) var outputColor: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<storage, read> kernel: array<AiryKernelRecord>;
@group(0) @binding(3) var<uniform> parameters: Parameters;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixel = invocation.xy;
  if (pixel.x >= parameters.width || pixel.y >= parameters.height) {
    return;
  }

  let center = vec2<i32>(pixel);
  let sourceExtent = vec2<i32>(
    i32(parameters.width) - 1,
    i32(parameters.height) - 1
  );
  var accumulated = vec3<f32>(0.0);
  var weightSum = vec3<f32>(0.0);

  for (var index = 0u; index < parameters.kernelCount; index += 1u) {
    let record = kernel[index];
    let coordinate = center + vec2<i32>(round(record.offsetX), round(record.offsetY));
    if (coordinate.x < 0 || coordinate.y < 0 ||
        coordinate.x >= i32(parameters.width) ||
        coordinate.y >= i32(parameters.height)) {
      continue;
    }

    let color = textureLoad(sourceColor, coordinate, 0).rgb;
    let weights = vec3<f32>(
      record.redWeight,
      record.greenWeight,
      record.blueWeight
    );
    accumulated += color * weights;
    weightSum += weights;
  }

  let centerColor = textureLoad(sourceColor, center, 0);
  let safeWeightSum = max(weightSum, vec3<f32>(1e-8));
  let result = accumulated / safeWeightSum;
  textureStore(outputColor, center, vec4<f32>(result, centerColor.a));
}
