struct Parameters {
  width: u32,
  height: u32,
  apertureBlades: u32,
  sampleCount: u32,
  focalLengthMm: f32,
  focusDistanceMm: f32,
  fNumber: f32,
  sensorHeightMm: f32,
  imageHeightPixels: f32,
  maxBlurRadiusPixels: f32,
  apertureRotationRadians: f32,
  anamorphicSqueeze: f32,
};

@group(0) @binding(0) var sourceColor: texture_2d<f32>;
@group(0) @binding(1) var linearViewDepth: texture_2d<f32>;
@group(0) @binding(2) var outputColor: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var<uniform> parameters: Parameters;

const PI: f32 = 3.141592653589793;
const GOLDEN_ANGLE: f32 = 2.399963229728653;
const DEPTH_EPSILON_METERS: f32 = 0.001;

fn circleOfConfusionRadiusPixels(viewDepthMeters: f32) -> f32 {
  let focal = parameters.focalLengthMm;
  let focus = parameters.focusDistanceMm;
  let objectDistance = max(viewDepthMeters * 1000.0, focal + 0.001);
  let sensorCoCDiameterMm =
    focal * focal * abs(objectDistance - focus) /
    (parameters.fNumber * objectDistance * max(focus - focal, 0.001));
  let diameterPixels = sensorCoCDiameterMm *
    parameters.imageHeightPixels / parameters.sensorHeightMm;
  return clamp(diameterPixels * 0.5, 0.0, parameters.maxBlurRadiusPixels);
}

fn apertureBoundary(angle: f32) -> f32 {
  let bladeCount = f32(parameters.apertureBlades);
  let sectorAngle = 2.0 * PI / bladeCount;
  let localAngle = angle - parameters.apertureRotationRadians;
  let foldedAngle = localAngle - round(localAngle / sectorAngle) * sectorAngle;
  return cos(PI / bladeCount) / max(cos(foldedAngle), 0.05);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixel = invocation.xy;
  if (pixel.x >= parameters.width || pixel.y >= parameters.height) {
    return;
  }

  let pixelCoord = vec2<i32>(pixel);
  let centerColor = textureLoad(sourceColor, pixelCoord, 0);
  let centerDepth = max(textureLoad(linearViewDepth, pixelCoord, 0).r, 0.0);
  let centerRadius = circleOfConfusionRadiusPixels(centerDepth);

  if (centerRadius < 0.35 || parameters.maxBlurRadiusPixels <= 0.0) {
    textureStore(outputColor, pixelCoord, centerColor);
    return;
  }

  var accumulatedColor = centerColor.rgb;
  var accumulatedWeight = 1.0;

  for (var sampleIndex = 0u; sampleIndex < parameters.sampleCount; sampleIndex += 1u) {
    let normalizedIndex = (f32(sampleIndex) + 0.5) / f32(parameters.sampleCount);
    let radialDistance = sqrt(normalizedIndex);
    let angle = f32(sampleIndex) * GOLDEN_ANGLE;
    let shapeScale = apertureBoundary(angle);
    let diskOffset = vec2<f32>(cos(angle), sin(angle)) *
      radialDistance * shapeScale;
    let pixelOffset = vec2<f32>(
      diskOffset.x * parameters.maxBlurRadiusPixels * parameters.anamorphicSqueeze,
      diskOffset.y * parameters.maxBlurRadiusPixels
    );
    let offset = vec2<i32>(round(pixelOffset));
    if (offset.x == 0 && offset.y == 0) {
      continue;
    }

    let sampleCoord = clamp(
      pixelCoord + offset,
      vec2<i32>(0),
      vec2<i32>(i32(parameters.width) - 1, i32(parameters.height) - 1)
    );
    let sampleDepth = max(textureLoad(linearViewDepth, sampleCoord, 0).r, 0.0);
    let sourceRadius = circleOfConfusionRadiusPixels(sampleDepth);
    let distanceToPixel = length(vec2<f32>(offset));

    // Gather only samples whose own circle of confusion covers this pixel.
    // A sharp foreground receiver blocks background blur leaking through it.
    if (distanceToPixel > sourceRadius + 0.5) {
      continue;
    }
    if (sampleDepth > centerDepth + DEPTH_EPSILON_METERS && centerRadius < 0.75) {
      continue;
    }

    let radialWeight = max(0.0, 1.0 - distanceToPixel / max(sourceRadius + 0.5, 0.5));
    let depthWeight = select(0.72, 1.0, sampleDepth <= centerDepth + DEPTH_EPSILON_METERS);
    let sampleWeight = radialWeight * depthWeight;
    if (sampleWeight <= 0.0) {
      continue;
    }

    let sampleColor = textureLoad(sourceColor, sampleCoord, 0);
    accumulatedColor += sampleColor.rgb * sampleWeight;
    accumulatedWeight += sampleWeight;
  }

  let result = accumulatedColor / max(accumulatedWeight, 1e-5);
  textureStore(outputColor, pixelCoord, vec4<f32>(result, centerColor.a));
}
