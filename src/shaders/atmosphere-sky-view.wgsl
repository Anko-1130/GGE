struct SkyViewParameters {
  sunDirection: vec4<f32>,
  radiiAndHeights: vec4<f32>,
  scattering: vec4<f32>,
  mieAndSolar: vec4<f32>,
  integration: vec4<u32>,
};

@group(0) @binding(0) var skyViewOutput: texture_storage_2d<rgba16float, write>;
@group(0) @binding(1) var transmittanceLUT: texture_2d<f32>;
@group(0) @binding(2) var<uniform> parameters: SkyViewParameters;
@group(0) @binding(3) var transmittanceSampler: sampler;

const PI: f32 = 3.141592653589793;

fn distanceToTop(radius: f32, mu: f32, topRadius: f32) -> f32 {
  let discriminant = radius * radius * (mu * mu - 1.0) + topRadius * topRadius;
  if (discriminant <= 0.0) { return 0.0; }
  return max(0.0, -radius * mu + sqrt(discriminant));
}

fn distanceToGround(radius: f32, mu: f32, groundRadius: f32) -> f32 {
  if (mu >= 0.0) { return 1e30; }
  let discriminant = radius * radius * (mu * mu - 1.0) + groundRadius * groundRadius;
  if (discriminant <= 0.0) { return 1e30; }
  let distance = -radius * mu - sqrt(discriminant);
  if (distance <= 0.0) { return 1e30; }
  return distance;
}

fn sampleTransmittance(mu: f32, altitude: f32, atmosphereHeight: f32) -> vec3<f32> {
  let uv = vec2<f32>(
    clamp(mu * 0.5 + 0.5, 0.0, 1.0),
    clamp(altitude / atmosphereHeight, 0.0, 1.0)
  );
  // Linear filtering removes angular/altitude banding from the low-resolution
  // transmittance LUT. Explicit LOD is valid in compute and avoids mip state.
  return max(textureSampleLevel(transmittanceLUT, transmittanceSampler, uv, 0.0).rgb, vec3<f32>(0.0));
}

fn rayleighPhase(cosine: f32) -> f32 {
  return 3.0 * (1.0 + cosine * cosine) / (16.0 * PI);
}

fn miePhase(cosine: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denominator = max(1.0 + g2 - 2.0 * g * cosine, 0.00001);
  return (1.0 - g2) / (4.0 * PI * pow(denominator, 1.5));
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let outputSize = textureDimensions(skyViewOutput);
  if (global_id.x >= outputSize.x || global_id.y >= outputSize.y) { return; }

  let groundRadius = parameters.radiiAndHeights.x;
  let topRadius = parameters.radiiAndHeights.y;
  let cameraAltitude = parameters.radiiAndHeights.z;
  let rayleighScaleHeight = parameters.radiiAndHeights.w;
  let atmosphereHeight = topRadius - groundRadius;
  let mieScaleHeight = parameters.mieAndSolar.x;
  let solarIrradiance = parameters.mieAndSolar.y;
  let mieG = clamp(parameters.mieAndSolar.z, 0.0, 0.98);
  let betaRayleigh = parameters.scattering.xyz;
  let betaMie = parameters.scattering.w;
  let stepCount = max(parameters.integration.x, 1u);

  let uv = (vec2<f32>(global_id.xy) + vec2<f32>(0.5)) / vec2<f32>(outputSize);
  let azimuth = (uv.x - 0.5) * (2.0 * PI);
  let mu = clamp(cos(uv.y * PI), -1.0, 1.0);
  let horizontal = sqrt(max(0.0, 1.0 - mu * mu));
  let viewDirection = normalize(vec3<f32>(horizontal * cos(azimuth), mu, horizontal * sin(azimuth)));
  let sunDirection = normalize(parameters.sunDirection.xyz);
  let cosineScattering = clamp(dot(viewDirection, sunDirection), -1.0, 1.0);

  let cameraRadius = groundRadius + clamp(cameraAltitude, 0.0, atmosphereHeight);
  let topDistance = distanceToTop(cameraRadius, mu, topRadius);
  let groundDistance = distanceToGround(cameraRadius, mu, groundRadius);
  let rayDistance = min(topDistance, groundDistance);
  if (rayDistance <= 0.0 || stepCount == 0u) {
    textureStore(skyViewOutput, vec2<i32>(global_id.xy), vec4<f32>(0.0, 0.0, 0.0, 1.0));
    return;
  }

  let stepLength = rayDistance / f32(stepCount);
  var opticalDepthRayleigh = 0.0;
  var opticalDepthMie = 0.0;
  var radiance = vec3<f32>(0.0);
  let sunRayleigh = betaRayleigh * (rayleighPhase(cosineScattering) * solarIrradiance);
  let sunMie = vec3<f32>(betaMie * miePhase(cosineScattering, mieG) * solarIrradiance);

  for (var stepIndex = 0u; stepIndex < stepCount; stepIndex += 1u) {
    let distance = (f32(stepIndex) + 0.5) * stepLength;
    let samplePosition = vec3<f32>(0.0, cameraRadius, 0.0) + viewDirection * distance;
    let sampleRadius = max(length(samplePosition), groundRadius);
    let sampleAltitude = sampleRadius - groundRadius;
    let radialUp = samplePosition / sampleRadius;
    let sunMu = dot(radialUp, sunDirection);
    let densityRayleigh = exp(-sampleAltitude / rayleighScaleHeight);
    let densityMie = exp(-sampleAltitude / mieScaleHeight);
    opticalDepthRayleigh += densityRayleigh * stepLength;
    opticalDepthMie += densityMie * stepLength;

    let viewTransmittance = exp(-betaRayleigh * opticalDepthRayleigh - vec3<f32>(betaMie * opticalDepthMie));
    let sunTransmittance = sampleTransmittance(sunMu, sampleAltitude, atmosphereHeight);
    let scattering = sunRayleigh * densityRayleigh + sunMie * densityMie;
    radiance += viewTransmittance * sunTransmittance * scattering * stepLength;
  }

  textureStore(skyViewOutput, vec2<i32>(global_id.xy), vec4<f32>(max(radiance, vec3<f32>(0.0)), 1.0));
}