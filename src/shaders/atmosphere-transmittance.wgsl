struct AtmosphereParameters {
  radiiAndScaleHeights: vec4<f32>,
  scatteringCoefficients: vec4<f32>,
  ozoneAbsorption: vec4<f32>,
  ozoneProfile: vec4<f32>,
  integration: vec4<u32>,
};

@group(0) @binding(0) var transmittanceOutput: texture_storage_2d<rgba16float, write>;
@group(0) @binding(1) var<uniform> atmosphere: AtmosphereParameters;

fn distanceToOuterAtmosphere(radius: f32, mu: f32, atmosphereRadius: f32) -> f32 {
  let discriminant = radius * radius * (mu * mu - 1.0) + atmosphereRadius * atmosphereRadius;
  if (discriminant <= 0.0) {
    return 0.0;
  }
  return max(0.0, -radius * mu + sqrt(discriminant));
}

fn hitsGroundBeforeAtmosphere(radius: f32, mu: f32, groundRadius: f32, atmosphereDistance: f32) -> bool {
  if (mu >= 0.0) {
    return false;
  }
  let discriminant = radius * radius * (mu * mu - 1.0) + groundRadius * groundRadius;
  if (discriminant <= 0.0) {
    return false;
  }
  let groundDistance = -radius * mu - sqrt(discriminant);
  return groundDistance > 0.0 && groundDistance < atmosphereDistance;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let outputSize = textureDimensions(transmittanceOutput);
  if (global_id.x >= outputSize.x || global_id.y >= outputSize.y) {
    return;
  }

  let groundRadius = atmosphere.radiiAndScaleHeights.x;
  let topRadius = atmosphere.radiiAndScaleHeights.y;
  let rayleighScaleHeight = atmosphere.radiiAndScaleHeights.z;
  let mieScaleHeight = atmosphere.radiiAndScaleHeights.w;
  let rayleighScattering = atmosphere.scatteringCoefficients.xyz;
  let mieScattering = atmosphere.scatteringCoefficients.w;
  let ozoneAbsorption = atmosphere.ozoneAbsorption.xyz;
  let ozonePeakAltitude = atmosphere.ozoneProfile.x;
  let ozoneHalfWidth = max(atmosphere.ozoneProfile.y, 1.0);
  let mieAbsorption = atmosphere.ozoneProfile.z;
  let integrationSteps = max(atmosphere.integration.z, 1u);

  let mu = clamp((f32(global_id.x) + 0.5) / f32(outputSize.x) * 2.0 - 1.0, -1.0, 1.0);
  let altitude = (f32(global_id.y) + 0.5) / f32(outputSize.y) * (topRadius - groundRadius);
  let radius = groundRadius + altitude;
  let rayleighDistance = distanceToOuterAtmosphere(radius, mu, topRadius);

  if (rayleighDistance <= 0.0 || hitsGroundBeforeAtmosphere(radius, mu, groundRadius, rayleighDistance)) {
    textureStore(transmittanceOutput, vec2<i32>(global_id.xy), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    return;
  }

  let stepLength = rayleighDistance / f32(integrationSteps);
  var opticalDepthRayleigh = 0.0;
  var opticalDepthMie = 0.0;
  var opticalDepthOzone = 0.0;
  for (var stepIndex = 0u; stepIndex < integrationSteps; stepIndex += 1u) {
    let distance = (f32(stepIndex) + 0.5) * stepLength;
    let sampleRadius = sqrt(
      radius * radius + distance * distance + 2.0 * radius * distance * mu
    );
    let sampleAltitude = max(0.0, sampleRadius - groundRadius);
    opticalDepthRayleigh += exp(-sampleAltitude / rayleighScaleHeight) * stepLength;
    opticalDepthMie += exp(-sampleAltitude / mieScaleHeight) * stepLength;
    let ozoneDensity = max(1.0 - abs(sampleAltitude - ozonePeakAltitude) / ozoneHalfWidth, 0.0);
    opticalDepthOzone += ozoneDensity * stepLength;
  }

  let opticalDepth = rayleighScattering * opticalDepthRayleigh +
    vec3<f32>((mieScattering + mieAbsorption) * opticalDepthMie) +
    ozoneAbsorption * opticalDepthOzone;
  let transmittance = exp(-opticalDepth);
  textureStore(transmittanceOutput, vec2<i32>(global_id.xy), vec4<f32>(transmittance, 1.0));
}