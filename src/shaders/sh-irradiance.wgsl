struct EvaluationParameters {
  count: u32,
  padding0: u32,
  padding1: u32,
  padding2: u32,
};

@group(0) @binding(0) var<storage, read> worldNormals: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read> shCoefficients: array<f32>;
@group(0) @binding(2) var<storage, read_write> irradianceOutput: array<vec4<f32>>;
@group(0) @binding(3) var<uniform> parameters: EvaluationParameters;

fn shCoefficient(index: u32) -> vec3<f32> {
  let offset = index * 3u;
  return vec3<f32>(
    shCoefficients[offset],
    shCoefficients[offset + 1u],
    shCoefficients[offset + 2u]
  );
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let index = global_id.x;
  if (index >= parameters.count) {
    return;
  }

  let normal = normalize(worldNormals[index].xyz);
  let x = normal.x;
  let y = normal.y;
  let z = normal.z;

  let basis0 = 0.28209479177387814;
  let basis1Y = 0.4886025119029199 * y;
  let basis1Z = 0.4886025119029199 * z;
  let basis1X = 0.4886025119029199 * x;
  let basis2XY = 1.0925484305920792 * x * y;
  let basis2YZ = 1.0925484305920792 * y * z;
  let basis2Z2 = 0.31539156525252005 * (3.0 * z * z - 1.0);
  let basis2XZ = 1.0925484305920792 * x * z;
  let basis2X2Y2 = 0.5462742152960396 * (x * x - y * y);

  var irradiance = shCoefficient(0u) * (basis0 * 3.141592653589793);
  irradiance += shCoefficient(1u) * (basis1Y * 2.0943951023931953);
  irradiance += shCoefficient(2u) * (basis1Z * 2.0943951023931953);
  irradiance += shCoefficient(3u) * (basis1X * 2.0943951023931953);
  irradiance += shCoefficient(4u) * (basis2XY * 0.7853981633974483);
  irradiance += shCoefficient(5u) * (basis2YZ * 0.7853981633974483);
  irradiance += shCoefficient(6u) * (basis2Z2 * 0.7853981633974483);
  irradiance += shCoefficient(7u) * (basis2XZ * 0.7853981633974483);
  irradiance += shCoefficient(8u) * (basis2X2Y2 * 0.7853981633974483);

  irradianceOutput[index] = vec4<f32>(max(irradiance, vec3<f32>(0.0)), 1.0);
}