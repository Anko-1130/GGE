struct SkyViewParameters {
  sunDirection: vec4<f32>,
  radiiAndHeights: vec4<f32>,
  scattering: vec4<f32>,
  mieAndSolar: vec4<f32>,
  ozoneAbsorption: vec4<f32>,
  ozoneProfile: vec4<f32>,
  nightSky: vec4<f32>, // lunar phase, airglow, aurora, light pollution
  nightSkyEffects: vec4<f32>, // stars, Milky Way, zodiacal light, time seconds
  solarSpectrum: vec4<f32>, // linear RGB solar spectral radiance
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
  let betaOzone = parameters.ozoneAbsorption.xyz;
  let ozonePeakAltitude = parameters.ozoneProfile.x;
  let ozoneHalfWidth = max(parameters.ozoneProfile.y, 1.0);
  let mieAbsorption = parameters.ozoneProfile.z;
  let moonPhase = clamp(parameters.nightSky.x, 0.0, 1.0);
  let airglowIntensity = parameters.nightSky.y;
  let auroraIntensity = parameters.nightSky.z;
  let lightPollution = parameters.nightSky.w;
  let starIntensity = parameters.nightSkyEffects.x;
  let galacticIntensity = parameters.nightSkyEffects.y;
  let zodiacalIntensity = parameters.nightSkyEffects.z;
  let timeSeconds = parameters.nightSkyEffects.w;
  let solarSpectrum = max(parameters.solarSpectrum.xyz, vec3<f32>(0.0));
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
  var opticalDepthOzone = 0.0;
  var radiance = vec3<f32>(0.0);
  let sunRayleigh = betaRayleigh * (rayleighPhase(cosineScattering) * solarIrradiance) * solarSpectrum;
  let sunMie = vec3<f32>(betaMie * miePhase(cosineScattering, mieG) * solarIrradiance) * solarSpectrum;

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
    let ozoneDensity = max(1.0 - abs(sampleAltitude - ozonePeakAltitude) / ozoneHalfWidth, 0.0);
    opticalDepthOzone += ozoneDensity * stepLength;

    let viewTransmittance = exp(
      -betaRayleigh * opticalDepthRayleigh -
      vec3<f32>((betaMie + mieAbsorption) * opticalDepthMie) -
      betaOzone * opticalDepthOzone
    );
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
      vec3<f32>(betaMie * densityMie)) * averageMultipleRadiance *
      (4.0 * PI) * solarSpectrum;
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
        solarIrradiance * groundSunMu * groundSunTransmittance * solarSpectrum;
      let viewTransmittance = exp(-betaRayleigh * opticalDepthRayleigh -
        vec3<f32>((betaMie + mieAbsorption) * opticalDepthMie) -
        betaOzone * opticalDepthOzone);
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
  radiance += solarSpectrum * solarDisc * solarEdge * solarVisible;

  let nightFactor = 1.0 - smoothstep(-0.18, 0.02, sunDirection.y);
  let aboveHorizon = smoothstep(-0.025, 0.025, mu);
  let pixelPosition = vec2<f32>(global_id.xy) + vec2<f32>(0.5);

  // A multi-population, sub-pixel stable star field. The phase seed animates
  // only low-amplitude twinkle; catalogue positions remain fixed in the sky.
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
  let starProfile = exp(-dot(starDelta, starDelta) * 2.15);
  let starPresence = select(0.0, 1.0, randomC > 0.963);
  let starBrightness = 0.9 + pow(clamp((randomC - 0.963) / 0.037, 0.0, 1.0), 2.5) * 185.0;
  let starColour = mix(vec3<f32>(0.54, 0.69, 1.0), vec3<f32>(1.0, 0.91, 0.76), fract(randomA * 71.3));
  let starTwinkle = 0.94 + 0.06 * sin(timeSeconds * (0.25 + randomB * 0.7) + randomA * 31.0);
  radiance += starColour * starBrightness * starPresence * starProfile *
    starTwinkle * starIntensity * nightFactor * aboveHorizon;

  // Galactic-plane emission with multi-frequency cloud structure and dark
  // molecular lanes, rather than a single sinusoidal stripe.
  let galacticPole = normalize(vec3<f32>(-0.867, 0.198, 0.456));
  let galacticLatitude = asin(clamp(dot(viewDirection, galacticPole), -1.0, 1.0));
  let galacticLongitude = atan2(viewDirection.z, viewDirection.x);
  let galacticBand = exp(-pow(galacticLatitude / 0.17, 2.0));
  let cloudA = 0.5 + 0.5 * sin(galacticLongitude * 13.0 + sin(galacticLongitude * 3.0 + galacticLatitude * 12.0));
  let cloudB = 0.5 + 0.5 * cos(galacticLongitude * 29.0 - galacticLatitude * 37.0);
  let dustLane = 0.5 + 0.5 * sin(galacticLongitude * 7.0 + galacticLatitude * 21.0);
  let galacticVariation = max(0.12 + 0.63 * cloudA + 0.25 * cloudB - 0.42 * dustLane, 0.0);
  let galacticRadiance = vec3<f32>(0.035, 0.046, 0.13) *
    galacticVariation * galacticBand * galacticIntensity * nightFactor * aboveHorizon;
  radiance += galacticRadiance;

  // Zodiacal/counter-glow follows the ecliptic plane and is attenuated by
  // twilight and local light pollution.
  let eclipticPole = normalize(vec3<f32>(0.397, 0.205, 0.895));
  let eclipticLatitude = asin(clamp(dot(viewDirection, eclipticPole), -1.0, 1.0));
  let antiSolarAngle = acos(clamp(dot(viewDirection, -sunDirection), -1.0, 1.0));
  let zodiacalBand = exp(-pow(eclipticLatitude / 0.095, 2.0));
  let zodiacalCore = exp(-pow(antiSolarAngle / 0.72, 2.0));
  radiance += vec3<f32>(0.034, 0.028, 0.018) * zodiacalIntensity *
    zodiacalBand * (0.12 + 0.88 * zodiacalCore) * nightFactor * aboveHorizon;

  // Natural airglow layer near the upper horizon.
  let airglowBand = exp(-pow((mu - 0.16) / 0.19, 2.0));
  let airglowWave = 0.82 + 0.18 * sin(azimuth * 5.0 + timeSeconds * 0.013);
  radiance += vec3<f32>(0.018, 0.052, 0.024) * airglowIntensity *
    airglowBand * airglowWave * nightFactor * aboveHorizon;

  // Electron-precipitation aurora curtains: nested broad bands and narrow
  // anisotropic rays evolve slowly while retaining coherent spatial structure.
  let auroraCentre = 0.22 + 0.055 * sin(azimuth * 3.7 + timeSeconds * 0.021) +
    0.018 * sin(azimuth * 11.0 - timeSeconds * 0.014);
  let auroraCurtain = exp(-pow((mu - auroraCentre) / 0.052, 2.0));
  let auroraRay = 0.22 + 0.78 * pow(abs(sin(azimuth * 42.0 + 2.8 * sin(azimuth * 5.0 + timeSeconds * 0.008))), 9.0);
  let auroraFold = 0.42 + 0.58 * pow(abs(sin(azimuth * 7.0 - timeSeconds * 0.01)), 2.0);
  let auroraGreen = vec3<f32>(0.025, 0.72, 0.31);
  let auroraViolet = vec3<f32>(0.31, 0.12, 0.68);
  let auroraColour = mix(auroraGreen, auroraViolet, clamp(0.5 + 0.5 * sin(azimuth * 1.35 + mu * 8.0), 0.0, 1.0));
  radiance += auroraColour * auroraIntensity * auroraCurtain * auroraRay *
    auroraFold * nightFactor * aboveHorizon;

  // Low-angle anthropogenic glow is deliberately separate from natural airglow.
  let pollutionHorizon = exp(-pow(max(mu, 0.0) / 0.22, 2.0));
  radiance += vec3<f32>(0.16, 0.065, 0.022) * lightPollution *
    pollutionHorizon * nightFactor * aboveHorizon;

  // Lunar phase orbit and resolved disc. A tangent basis preserves a smooth
  // ecliptic-like path even when the sun approaches the local zenith.
  var moonAxis = cross(sunDirection, vec3<f32>(0.0, 0.0, 1.0));
  if (length(moonAxis) < 1e-4) {
    moonAxis = cross(sunDirection, vec3<f32>(1.0, 0.0, 0.0));
  }
  moonAxis = normalize(moonAxis);
  let phaseAngle = moonPhase * 2.0 * PI;
  let moonDirection = normalize(sunDirection * cos(phaseAngle) + moonAxis * sin(phaseAngle));
  let moonRight = normalize(cross(moonDirection, moonAxis));
  let moonUp = normalize(cross(moonDirection, moonRight));
  let moonRadius = 0.0045;
  let moonX = dot(viewDirection, moonRight);
  let moonY = dot(viewDirection, moonUp);
  let moonRadialSquared = (moonX * moonX + moonY * moonY) / (sin(moonRadius) * sin(moonRadius));
  let moonEdge = 1.0 - smoothstep(0.94, 1.04, moonRadialSquared);
  let moonDepth = sqrt(max(1.0 - moonRadialSquared, 0.0));
  let moonSurfaceNormal = normalize(
    moonDirection * moonDepth +
    moonRight * (moonX / max(sin(moonRadius), 1e-5)) +
    moonUp * (moonY / max(sin(moonRadius), 1e-5))
  );
  let lunarIllumination = max(dot(moonSurfaceNormal, -sunDirection), 0.0);
  let lunarPhaseEnergy = 0.5 * (1.0 - cos(phaseAngle));
  let craterPattern = 0.92 + 0.08 * sin(moonX * 3900.0 + sin(moonY * 1700.0)) *
    cos(moonY * 2700.0 - moonX * 900.0);
  let lunarSurface = 0.12 + 0.88 * lunarIllumination;
  let moonRadiance = vec3<f32>(0.16, 0.18, 0.23) * lunarSurface *
    craterPattern * lunarPhaseEnergy * nightFactor * aboveHorizon * moonEdge;
  radiance += moonRadiance;

  textureStore(skyViewOutput, vec2<i32>(global_id.xy), vec4<f32>(clamp(radiance, vec3<f32>(0.0), vec3<f32>(65000.0)), 1.0));
}