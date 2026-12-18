struct SSRParameters {
  inverseProjection: mat4x4<f32>,
  projection: mat4x4<f32>,
  resolution: vec4<u32>,
  march: vec4<f32>,
};

@group(0) @binding(0) var depthPyramid: texture_2d<f32>;
@group(0) @binding(1) var sceneColor: texture_2d<f32>;
@group(0) @binding(2) var viewNormals: texture_2d<f32>;
@group(0) @binding(3) var roughnessTexture: texture_2d<f32>;
@group(0) @binding(4) var reflectionOutput: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var<uniform> parameters: SSRParameters;

fn projectToScreen(viewPosition: vec3<f32>) -> vec3<f32> {
  let clip = parameters.projection * vec4<f32>(viewPosition, 1.0);
  return clip.xyz / clip.w;
}

fn uvToPixel(uv: vec2<f32>, size: vec2<u32>) -> vec2<i32> {
  let coordinate = vec2<u32>(clamp(uv * vec2<f32>(size), vec2<f32>(0.0), vec2<f32>(size) - vec2<f32>(1.0)));
  return vec2<i32>(coordinate);
}

fn miss() -> vec4<f32> {
  return vec4<f32>(0.0, 0.0, 0.0, 0.0);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let size = parameters.resolution.xy;
  if (global_id.x >= size.x || global_id.y >= size.y) {
    return;
  }

  let pixel = vec2<i32>(global_id.xy);
  let uv = (vec2<f32>(global_id.xy) + vec2<f32>(0.5)) / vec2<f32>(size);
  let sourceDepth = textureLoad(depthPyramid, pixel, 0).x;
  if (sourceDepth >= 0.999999) {
    textureStore(reflectionOutput, pixel, miss());
    return;
  }

  let ndc = vec4<f32>(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, sourceDepth, 1.0);
  let viewHomogeneous = parameters.inverseProjection * ndc;
  let viewPosition = viewHomogeneous.xyz / viewHomogeneous.w;
  let normalInput = textureLoad(viewNormals, pixel, 0).xyz;
  let roughness = clamp(textureLoad(roughnessTexture, pixel, 0).x, 0.0, 1.0);
  let roughnessCutoff = parameters.march.w;
  if (roughness >= roughnessCutoff || dot(normalInput, normalInput) < 0.5) {
    textureStore(reflectionOutput, pixel, miss());
    return;
  }
  let normal = normalize(normalInput);

  let incident = normalize(viewPosition);
  let reflectionDirection = normalize(reflect(incident, normal));
  if (reflectionDirection.z >= -0.0001) {
    textureStore(reflectionOutput, pixel, miss());
    return;
  }

  let maxDistance = parameters.march.x;
  let thickness = parameters.march.y;
  let baseStride = parameters.march.z;
  let maxSteps = parameters.resolution.w;
  let mipCount = parameters.resolution.z;
  let origin = viewPosition + normal * (thickness * 2.0);
  var travel = baseStride;
  var hitColor = vec4<f32>(0.0);

  for (var step = 0u; step < maxSteps; step += 1u) {
    if (travel > maxDistance) {
      break;
    }

    let rayPosition = origin + reflectionDirection * travel;
    let projected = projectToScreen(rayPosition);
    if (projected.z <= 0.0 || projected.z >= 1.0) {
      break;
    }

    let rayUv = vec2<f32>(projected.x * 0.5 + 0.5, 1.0 - (projected.y * 0.5 + 0.5));
    if (any(rayUv <= vec2<f32>(0.0)) || any(rayUv >= vec2<f32>(1.0))) {
      break;
    }

    let requestedMip = u32(max(0.0, floor(log2(1.0 + travel / max(baseStride, 0.001)) * 0.5)));
    let mip = min(requestedMip, mipCount - 1u);
    let mipSize = textureDimensions(depthPyramid, mip);
    let mipPixel = uvToPixel(rayUv, mipSize);
    let coarseDepth = textureLoad(depthPyramid, mipPixel, i32(mip)).x;
    let coarseDelta = projected.z - coarseDepth;

    if (coarseDelta >= -thickness) {
      let finePixel = uvToPixel(rayUv, size);
      let fineDepth = textureLoad(depthPyramid, finePixel, 0).x;
      let fineDelta = projected.z - fineDepth;
      if (fineDelta >= 0.0 && fineDelta <= thickness) {
        let edgeDistance = min(
          min(rayUv.x, 1.0 - rayUv.x),
          min(rayUv.y, 1.0 - rayUv.y)
        );
        let edgeConfidence = clamp(edgeDistance / 0.08, 0.0, 1.0);
        let roughnessConfidence = 1.0 - roughness / max(roughnessCutoff, 0.001);
        let distanceConfidence = 1.0 - clamp(travel / maxDistance, 0.0, 1.0);
        let confidence = edgeConfidence * roughnessConfidence * distanceConfidence;
        let color = textureLoad(sceneColor, finePixel, 0);
        hitColor = vec4<f32>(color.rgb, confidence);
        break;
      }
    }

    let strideScale = 1.0 + f32(mip) * 0.45;
    travel += baseStride * strideScale;
  }

  textureStore(reflectionOutput, pixel, hitColor);
}