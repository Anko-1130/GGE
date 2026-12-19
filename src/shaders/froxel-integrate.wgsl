struct FroxelParameters {
  columns: u32,
  rows: u32,
  depthSlices: u32,
  tileSize: u32,
  nearPlane: f32,
  farPlane: f32,
  padding0: u32,
  padding1: u32,
};

@group(0) @binding(0) var<storage, read> sourceTerms: array<vec4<f32>>;
@group(0) @binding(1) var integratedVolume: texture_storage_3d<rgba16float, write>;
@group(0) @binding(2) var<uniform> parameters: FroxelParameters;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let x = invocation.x;
  let y = invocation.y;
  if (x >= parameters.columns || y >= parameters.rows) {
    return;
  }

  var accumulatedRadiance = vec3<f32>(0.0);
  var accumulatedTransmittance = 1.0;
  var previousDepth = parameters.nearPlane;
  let depthRatio = parameters.farPlane / parameters.nearPlane;

  for (var slice = 0u; slice < parameters.depthSlices; slice += 1u) {
    let depthFraction = f32(slice + 1u) / f32(parameters.depthSlices);
    let currentDepth = parameters.nearPlane * pow(depthRatio, depthFraction);
    let segmentLength = max(currentDepth - previousDepth, 0.0);
    let sourceIndex = x + parameters.columns * (y + parameters.rows * slice);
    let sourceTerm = sourceTerms[sourceIndex];
    let sourceRadiancePerMeter = max(sourceTerm.rgb, vec3<f32>(0.0));
    let extinction = max(sourceTerm.a, 0.0);
    let segmentTransmittance = exp(-extinction * segmentLength);
    var integralScale = segmentLength;
    if (extinction > 1e-8) {
      integralScale = (1.0 - segmentTransmittance) / extinction;
    }

    accumulatedRadiance += accumulatedTransmittance *
      sourceRadiancePerMeter * integralScale;
    accumulatedTransmittance *= segmentTransmittance;

    textureStore(
      integratedVolume,
      vec3<i32>(i32(x), i32(y), i32(slice)),
      vec4<f32>(accumulatedRadiance, accumulatedTransmittance)
    );
    previousDepth = currentDepth;
  }
}
