export const WEBGL_SSR_VERTEX_SHADER = `in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export const WEBGL_SSR_FRAGMENT_SHADER = `precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tDepthPyramid;
uniform sampler2D tSceneColor;
uniform sampler2D tViewNormals;
uniform sampler2D tRoughness;
uniform mat4 uInverseProjection;
uniform mat4 uProjection;
uniform ivec4 uResolution; // width, height, mip count, max steps
uniform vec4 uMarch; // max distance, thickness, stride, roughness cutoff

ivec2 uvToPixel(vec2 uv, ivec2 size) {
  return clamp(
    ivec2(floor(uv * vec2(size))),
    ivec2(0),
    size - ivec2(1)
  );
}

vec3 projectToScreen(vec3 viewPosition) {
  vec4 clip = uProjection * vec4(viewPosition, 1.0);
  vec3 ndc = clip.xyz / clip.w;
  return vec3(ndc.xy * 0.5 + 0.5, ndc.z * 0.5 + 0.5);
}

vec4 missResult() {
  return vec4(0.0);
}

void main() {
  ivec2 size = uResolution.xy;
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  float sourceDepth = texelFetch(tDepthPyramid, pixel, 0).r;
  if (sourceDepth >= 0.999999) {
    fragColor = missResult();
    return;
  }

  vec2 uv = (vec2(pixel) + vec2(0.5)) / vec2(size);
  vec4 ndc = vec4(uv * 2.0 - 1.0, sourceDepth * 2.0 - 1.0, 1.0);
  vec4 viewHomogeneous = uInverseProjection * ndc;
  vec3 viewPosition = viewHomogeneous.xyz / viewHomogeneous.w;

  vec3 normalInput = texelFetch(tViewNormals, pixel, 0).xyz;
  float roughness = clamp(texelFetch(tRoughness, pixel, 0).r, 0.0, 1.0);
  if (roughness >= uMarch.w || dot(normalInput, normalInput) < 0.5) {
    fragColor = missResult();
    return;
  }

  vec3 normal = normalize(normalInput);
  vec3 incident = normalize(viewPosition);
  vec3 reflectionDirection = normalize(reflect(incident, normal));
  if (reflectionDirection.z >= -0.0001) {
    fragColor = missResult();
    return;
  }

  float maxDistance = uMarch.x;
  float thickness = uMarch.y;
  float baseStride = uMarch.z;
  float travel = baseStride;
  vec3 origin = viewPosition + normal * (thickness * 2.0);
  vec4 hitColor = missResult();

  for (int stepIndex = 0; stepIndex < 512; ++stepIndex) {
    if (stepIndex >= uResolution.w || travel > maxDistance) break;
    vec3 rayPosition = origin + reflectionDirection * travel;
    vec3 projected = projectToScreen(rayPosition);
    if (projected.z <= 0.0 || projected.z >= 1.0) break;

    vec2 rayUV = projected.xy;
    if (any(lessThanEqual(rayUV, vec2(0.0))) ||
        any(greaterThanEqual(rayUV, vec2(1.0)))) break;

    int requestedMip = int(max(
      0.0,
      floor(log2(1.0 + travel / max(baseStride, 0.001)) * 0.5)
    ));
    int mip = min(requestedMip, uResolution.z - 1);
    ivec2 mipSize = textureSize(tDepthPyramid, mip);
    ivec2 mipPixel = uvToPixel(rayUV, mipSize);
    float coarseDepth = texelFetch(tDepthPyramid, mipPixel, mip).r;
    float coarseDelta = projected.z - coarseDepth;

    if (coarseDelta >= -thickness) {
      ivec2 finePixel = uvToPixel(rayUV, size);
      float fineDepth = texelFetch(tDepthPyramid, finePixel, 0).r;
      float fineDelta = projected.z - fineDepth;
      if (fineDelta >= 0.0 && fineDelta <= thickness) {
        float edgeDistance = min(
          min(rayUV.x, 1.0 - rayUV.x),
          min(rayUV.y, 1.0 - rayUV.y)
        );
        float edgeConfidence = clamp(edgeDistance / 0.08, 0.0, 1.0);
        float roughnessConfidence = 1.0 - roughness / max(uMarch.w, 0.001);
        float distanceConfidence = 1.0 - clamp(travel / maxDistance, 0.0, 1.0);
        float confidence = edgeConfidence * roughnessConfidence * distanceConfidence;
        vec3 color = texelFetch(tSceneColor, finePixel, 0).rgb;
        hitColor = vec4(color, confidence);
        break;
      }
    }

    float strideScale = 1.0 + float(mip) * 0.45;
    travel += baseStride * strideScale;
  }

  fragColor = hitColor;
}`;

export function createWebGLSSRUniforms({
  depthPyramid = null,
  sceneColor = null,
  viewNormals = null,
  roughness = null,
  camera,
  width,
  height,
  mipLevelCount,
  options
}) {
  if (!Number.isSafeInteger(width) || width < 1 ||
      !Number.isSafeInteger(height) || height < 1 ||
      !Number.isSafeInteger(mipLevelCount) || mipLevelCount < 1) {
    throw new RangeError("WebGL SSR dimensions and mip count must be positive safe integers.");
  }
  if (!camera?.isCamera) throw new TypeError("WebGL SSR requires a Three.js Camera.");
  if (!options || typeof options !== "object") {
    throw new TypeError("WebGL SSR requires validated reflection options.");
  }
  camera.updateProjectionMatrix();
  return {
    tDepthPyramid: { value: depthPyramid },
    tSceneColor: { value: sceneColor },
    tViewNormals: { value: viewNormals },
    tRoughness: { value: roughness },
    uInverseProjection: { value: camera.projectionMatrixInverse.clone() },
    uProjection: { value: camera.projectionMatrix.clone() },
    uResolution: {
      value: [width, height, mipLevelCount, options.maxSteps]
    },
    uMarch: {
      value: [
        options.maxDistance,
        options.thickness,
        options.stride,
        options.roughnessCutoff
      ]
    }
  };
}
