struct MediumCell {
  worldPositionExtinction: vec4<f32>,
  scatteringAndAnisotropy: vec4<f32>,
};

struct LocalLight {
  positionAndType: vec4<f32>,
  directionAndRange: vec4<f32>,
  radianceAndInnerCos: vec4<f32>,
  parameters: vec4<f32>,
};

struct Parameters {
  columns: u32,
  rows: u32,
  depthSlices: u32,
  lightCount: u32,
  cameraPosition: vec4<f32>,
  sunDirectionAndIntensity: vec4<f32>,
  sunRadiance: vec4<f32>,
};

@group(0) @binding(0) var<storage, read> mediumCells: array<MediumCell>;
@group(0) @binding(1) var<storage, read> localLights: array<LocalLight>;
@group(0) @binding(2) var<storage, read> sunVisibility: array<f32>;
@group(0) @binding(3) var<storage, read> localVisibility: array<f32>;
@group(0) @binding(4) var<storage, read_write> sourceTerms: array<vec4<f32>>;
@group(0) @binding(5) var<uniform> parameters: Parameters;

const PI: f32 = 3.141592653589793;

fn henyeyGreenstein(cosTheta: f32, anisotropy: f32) -> f32 {
  let g = clamp(anisotropy, -0.95, 0.95);
  let g2 = g * g;
  let denominator = pow(max(1.0 + g2 - 2.0 * g * clamp(cosTheta, -1.0, 1.0), 1e-6), 1.5);
  return (1.0 - g2) / (4.0 * PI * denominator);
}

fn rangeFalloff(distanceToLight: f32, range: f32) -> f32 {
  let normalizedDistance = distanceToLight / max(range, 1e-4);
  let smoothRange = clamp(1.0 - pow(normalizedDistance, 4.0), 0.0, 1.0);
  return smoothRange * smoothRange;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let cellIndex = invocation.x;
  let cellCount = parameters.columns * parameters.rows * parameters.depthSlices;
  if (cellIndex >= cellCount) {
    return;
  }

  let cell = mediumCells[cellIndex];
  let worldPosition = cell.worldPositionExtinction.xyz;
  let extinction = max(cell.worldPositionExtinction.w, 0.0);
  let scatteringCoefficient = max(cell.scatteringAndAnisotropy.xyz, vec3<f32>(0.0));
  let anisotropy = clamp(cell.scatteringAndAnisotropy.w, -0.95, 0.95);
  let viewOffset = parameters.cameraPosition.xyz - worldPosition;
  let viewDirection = select(vec3<f32>(0.0, 0.0, 1.0), normalize(viewOffset), dot(viewOffset, viewOffset) > 1e-12);

  let sunDirection = normalize(parameters.sunDirectionAndIntensity.xyz);
  let sunIntensity = max(parameters.sunDirectionAndIntensity.w, 0.0);
  let sunVisibilityValue = clamp(sunVisibility[cellIndex], 0.0, 1.0);
  let sunPhase = henyeyGreenstein(dot(-sunDirection, viewDirection), anisotropy);
  var incidentRadiance = max(parameters.sunRadiance.rgb, vec3<f32>(0.0)) *
    sunIntensity * sunPhase * sunVisibilityValue;

  for (var lightIndex = 0u; lightIndex < parameters.lightCount; lightIndex += 1u) {
    let light = localLights[lightIndex];
    let lightType = u32(round(light.positionAndType.w));
    var toLight = vec3<f32>(0.0);
    var attenuation = 1.0;

    if (lightType == 0u) {
      toLight = normalize(light.directionAndRange.xyz);
    } else {
      let offset = light.positionAndType.xyz - worldPosition;
      let distanceSquared = max(dot(offset, offset), light.parameters.y * light.parameters.y);
      let distanceToLight = sqrt(distanceSquared);
      toLight = offset / max(distanceToLight, 1e-5);
      attenuation = rangeFalloff(distanceToLight, light.directionAndRange.w) /
        max(distanceSquared, 1e-4);

      if (lightType == 2u) {
        let fromLight = -toLight;
        let coneCosine = dot(normalize(light.directionAndRange.xyz), fromLight);
        attenuation *= smoothstep(light.parameters.x, light.radianceAndInnerCos.w, coneCosine);
      }
    }

    let visibilityIndex = cellIndex * parameters.lightCount + lightIndex;
    let visibility = clamp(localVisibility[visibilityIndex], 0.0, 1.0);
    let phase = henyeyGreenstein(dot(-toLight, viewDirection), anisotropy);
    incidentRadiance += max(light.radianceAndInnerCos.rgb, vec3<f32>(0.0)) *
      attenuation * phase * visibility;
  }

  let sourceRadiancePerMeter = scatteringCoefficient * incidentRadiance;
  sourceTerms[cellIndex] = vec4<f32>(sourceRadiancePerMeter, extinction);
}
