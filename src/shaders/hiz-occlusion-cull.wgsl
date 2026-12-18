struct OcclusionCandidate {
  bounds: vec4<u32>,
  depth: vec4<f32>,
};

struct OcclusionConfiguration {
  width: u32,
  height: u32,
  mipCount: u32,
  candidateCount: u32,
};

@group(0) @binding(0) var depthPyramid: texture_2d<f32>;
@group(0) @binding(1) var<storage, read> candidates: array<OcclusionCandidate>;
@group(0) @binding(2) var<storage, read_write> visibility: array<u32>;
@group(0) @binding(3) var<uniform> configuration: OcclusionConfiguration;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let index = global_id.x;
  if (index >= configuration.candidateCount) {
    return;
  }

  let candidate = candidates[index];
  let minimum = candidate.bounds.xy;
  let maximum = candidate.bounds.zw;
  if (maximum.x < minimum.x || maximum.y < minimum.y ||
      maximum.x >= configuration.width || maximum.y >= configuration.height) {
    visibility[index] = 1u;
    return;
  }

  let candidateDepth = candidate.depth.x;
  let bias = max(candidate.depth.y, 0.0);
  if (candidateDepth < 0.0 || candidateDepth > 1.0) {
    visibility[index] = 1u;
    return;
  }

  let span = max(maximum.x - minimum.x + 1u, maximum.y - minimum.y + 1u);
  var mip = 0u;
  while (mip + 1u < configuration.mipCount && (span >> mip) > 8u) {
    mip += 1u;
  }

  let mipSize = textureDimensions(depthPyramid, i32(mip));
  let minCell = minimum >> mip;
  let maxCell = maximum >> mip;
  let spanX = maxCell.x - minCell.x + 1u;
  let spanY = maxCell.y - minCell.y + 1u;
  if (spanX > 16u || spanY > 16u || maxCell.x >= mipSize.x || maxCell.y >= mipSize.y) {
    visibility[index] = 1u;
    return;
  }

  var occluded = true;
  for (var y = 0u; y < 16u; y += 1u) {
    if (y >= spanY) {
      break;
    }
    for (var x = 0u; x < 16u; x += 1u) {
      if (x >= spanX) {
        break;
      }
      let sampleCoordinate = vec2<i32>(minCell + vec2<u32>(x, y));
      let maximumOccluderDepth = textureLoad(depthPyramid, sampleCoordinate, i32(mip)).x;
      if (maximumOccluderDepth >= candidateDepth - bias) {
        occluded = false;
        break;
      }
    }
    if (!occluded) {
      break;
    }
  }

  visibility[index] = select(1u, 0u, occluded);
}