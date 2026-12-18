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
@group(0) @binding(4) var multiScatteringLUT: texture_2d<f32>;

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
  let groundAlbedo = clamp(parameters.mieAndSolar.w, 0.0, 1.0);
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
    let multipleUv = vec2<f32>(
      clamp(sunMu * 0.5 + 0.5, 0.0, 1.0),
      clamp(sampleAltitude / atmosphereHeight, 0.0, 1.0)
    );
    let averageMultipleRadiance = max(
      textureSampleLevel(multiScatteringLUT, transmittanceSampler, multipleUv, 0.0).rgb,
      vec3<f32>(0.0)
    );
    let multipleScattering = (betaRayleigh * densityRayleigh +
      vec3<f32>(betaMie * densityMie)) * averageMultipleRadiance * (4.0 * PI);
    radiance += viewTransmittance *
      (sunTransmittance * scattering + multipleScattering) * stepLength;
  }

  // Diffuse ground bounce links the atmospheric sky and the ground albedo.
  if (groundDistance < topDistance && groundDistance < 1e29) {
    let groundPosition = vec3<f32>(0.0, cameraRadius, 0.0) + viewDirection * groundDistance;
    let groundRadiusAtHit = max(length(groundPosition), groundRadius);
    let groundNormal = groundPosition / groundRadiusAtHit;
    let groundSunMu = max(dot(groundNormal, sunDirection), 0.0);
    if (groundSunMu > 0.0) {
      let groundSunTransmittance = sampleTransmittance(groundSunMu, 0.0, atmosphereHeight);
      let groundRadiance = vec3<f32>(groundAlbedo / PI) *
        solarIrradiance * groundSunMu * groundSunTransmittance;
      let viewTransmittance = exp(-betaRayleigh * opticalDepthRayleigh -
        vec3<f32>(betaMie * opticalDepthMie));
      radiance += viewTransmittance * groundRadiance;
    }
  }

  // Solar disc uses finite angular size and remains linear HDR. Clamp to half-float
  // range to keep the RGBA16F sky LUT finite on all WebGPU implementations.
  let solarAngularRadius = 0.00465;
  let solarCosine = dot(viewDirection, sunDirection);
  let solarEdge = smoothstep(cos(solarAngularRadius + 0.0015), cos(solarAngularRadius - 0.0015), solarCosine);
  let solarDisc = min(solarIrradiance / (PI * solarAngularRadius * solarAngularRadius), 60000.0);
  let solarVisible = select(0.0, 1.0, sunDirection.y > 0.0 && mu > 0.0 && groundDistance > topDistance);
  radiance += vec3<f32>(solarDisc * solarEdge * solarVisible);

  let nightFactor = 1.0 - smoothstep(-0.18, 0.02, sunDirection.y);
  let aboveHorizon = smoothstep(-0.025, 0.025, mu);

  // A stable jittered 4x4-cell star field gives sub-pixel star shapes without
  // frame noise. Brightness and chroma are deterministic for temporal stability.
  let pixelPosition = vec2<f32>(global_id.xy) + vec2<f32>(0.5);
  let starCell = vec2<u32>(floor(pixelPosition / 4.0));
  let hashInput = starCell.x * 1973u + starCell.y * 9277u + 0x68bc21ebu;
  var hash = hashInput;
  hash = (hash ^ (hash >> 16u)) * 0x7feb352du;
  hash = (hash ^ (hash >> 15u)) * 0x846ca68bu;
  hash = hash ^ (hash >> 16u);
  let randomA = f32(hash & 0x00ffffffu) / 16777216.0;
  let randomB = f32((hash >> 8u) & 0x00ffffffu) / 16777216.0;
  let randomC = f32((hash >> 16u) & 0x0000ffffu) / 65536.0;
  let starPosition = vec2<f32>(starCell) * 4.0 + vec2<f32>(randomA, randomB) * 4.0;
  let starDelta = pixelPosition - starPosition;
  let starProfile = exp(-dot(starDelta, starDelta) * 1.8);
  let starPresence = select(0.0, 1.0, randomC > 0.965);
  let starBrightness = 2.0 + pow(clamp((randomC - 0.965) / 0.035, 0.0, 1.0), 2.0) * 140.0;
  let starColour = mix(vec3<f32>(0.58, 0.72, 1.0), vec3<f32>(1.0, 0.91, 0.78), fract(randomA * 71.3));
  radiance += starColour * starBrightness * starPresence * starProfile * nightFactor * aboveHorizon;

  // A quiet galactic band adds large-scale structure behind individual stars.
  let galacticPole = normalize(vec3<f32>(-0.867, 0.198, 0.456));
  let galacticLatitude = asin(clamp(dot(viewDirection, galacticPole), -1.0, 1.0));
  let galacticBand = exp(-pow(galacticLatitude / 0.19, 2.0));
  let galacticVariation = 0.45 + 0.25 * sin(azimuth * 17.0 + sin(mu * 13.0)) +
    0.18 * cos(azimuth * 31.0 - mu * 23.0);
  let galacticRadiance = vec3<f32>(0.035, 0.045, 0.12) *
    max(galacticVariation, 0.0) * galacticBand * nightFactor * aboveHorizon;
  radiance += galacticRadiance;

  // Full-moon approximation opposite the sun; its low radiance remains separate
  // from direct sunlight and is complemented by the lunar directional fill.
  let moonCosine = dot(viewDirection, -sunDirection);
  let moonRadius = 0.0045;
  let moonEdge = smoothstep(cos(moonRadius + 0.0015), cos(moonRadius - 0.0015), moonCosine);
  radiance += vec3<f32>(0.22, 0.25, 0.32) * moonEdge * nightFactor * aboveHorizon;

  textureStore(skyViewOutput, vec2<i32>(global_id.xy), vec4<f32>(clamp(radiance, vec3<f32>(0.0), vec3<f32>(65000.0)), 1.0));
}