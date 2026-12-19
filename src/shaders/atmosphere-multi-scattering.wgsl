// GGE second-order multiple-scattering approximation LUT.
// Each texel represents altitude x solar zenith cosine. The integral averages
// first-order in-scattered radiance over a deterministic Fibonacci sphere;
// the sky-view pass re-scatters this ambient radiance through local density.
struct MultiScatteringParameters {
  radiiAndHeights: vec4<f32>, // ground, top, Rayleigh scale height, Mie scale height
  scattering: vec4<f32>,      // Rayleigh RGB, Mie scalar
  solarAndPhase: vec4<f32>,   // solar irradiance, Mie g, padding
  ozoneAbsorption: vec4<f32>,
  ozoneProfile: vec4<f32>,    // peak altitude, half width, Mie absorption, padding
  integration: vec4<u32>,     // directions, path steps, output width, output height
};
@group(0) @binding(0) var multiScatteringOutput: texture_storage_2d<rgba16float, write>;
@group(0) @binding(1) var transmittanceLUT: texture_2d<f32>;
@group(0) @binding(2) var transmittanceSampler: sampler;
@group(0) @binding(3) var<uniform> parameters: MultiScatteringParameters;

const PI: f32 = 3.141592653589793;
const GOLDEN_ANGLE: f32 = 2.399963229728653;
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
  return max(textureSampleLevel(transmittanceLUT, transmittanceSampler, uv, 0.0).rgb, vec3<f32>(0.0));
}
fn rayleighPhase(cosine: f32) -> f32 {
  return 3.0 * (1.0 + cosine * cosine) / (16.0 * PI);
}
fn miePhase(cosine: f32, g: f32) -> f32 {
  let g2 = g * g;
  let denominator = max(1.0 + g2 - 2.0 * g * cosine, 1e-5);
  return (1.0 - g2) / (4.0 * PI * pow(denominator, 1.5));
}
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let size = textureDimensions(multiScatteringOutput);
  if (gid.x >= size.x || gid.y >= size.y) { return; }

  let groundRadius = parameters.radiiAndHeights.x;
  let topRadius = parameters.radiiAndHeights.y;
  let rayleighScaleHeight = parameters.radiiAndHeights.z;
  let mieScaleHeight = parameters.radiiAndHeights.w;
  let betaRayleigh = parameters.scattering.xyz;
  let betaMie = parameters.scattering.w;
  let solarIrradiance = parameters.solarAndPhase.x;
  let mieG = clamp(parameters.solarAndPhase.y, 0.0, 0.98);
  let ozoneAbsorption = parameters.ozoneAbsorption.xyz;
  let ozonePeakAltitude = parameters.ozoneProfile.x;
  let ozoneHalfWidth = max(parameters.ozoneProfile.y, 1.0);
  let mieAbsorption = parameters.ozoneProfile.z;
  let directionCount = max(parameters.integration.x, 1u);
  let pathSteps = max(parameters.integration.y, 1u);
  let atmosphereHeight = topRadius - groundRadius;

  let uv = (vec2<f32>(gid.xy) + vec2<f32>(0.5)) / vec2<f32>(size);
  let sunMu = clamp(uv.x * 2.0 - 1.0, -1.0, 1.0);
  let altitude = uv.y * atmosphereHeight;
  let radius = groundRadius + altitude;
  let sunDirection = normalize(vec3<f32>(sqrt(max(1.0 - sunMu * sunMu, 0.0)), sunMu, 0.0));
  var averageFirstOrderRadiance = vec3<f32>(0.0);

  for (var rayIndex = 0u; rayIndex < directionCount; rayIndex += 1u) {
    let z = 1.0 - 2.0 * (f32(rayIndex) + 0.5) / f32(directionCount);
    let radial = sqrt(max(1.0 - z * z, 0.0));
    let phi = GOLDEN_ANGLE * f32(rayIndex);
    let direction = vec3<f32>(radial * cos(phi), z, radial * sin(phi));
    let topDistance = distanceToTop(radius, direction.y, topRadius);
    let groundDistance = distanceToGround(radius, direction.y, groundRadius);
    let rayDistance = min(topDistance, groundDistance);
    if (rayDistance <= 0.0) { continue; }

    let stepLength = rayDistance / f32(pathSteps);
    var opticalDepthRayleigh = 0.0;
    var opticalDepthMie = 0.0;
    var opticalDepthOzone = 0.0;
    var rayRadiance = vec3<f32>(0.0);
    let cosineScattering = clamp(dot(-direction, sunDirection), -1.0, 1.0);
    let phaseRayleigh = rayleighPhase(cosineScattering);
    let phaseMie = miePhase(cosineScattering, mieG);

    for (var stepIndex = 0u; stepIndex < pathSteps; stepIndex += 1u) {
      let distance = (f32(stepIndex) + 0.5) * stepLength;
      let samplePosition = vec3<f32>(0.0, radius, 0.0) + direction * distance;
      let sampleRadius = max(length(samplePosition), groundRadius);
      let sampleAltitude = sampleRadius - groundRadius;
      let radialUp = samplePosition / sampleRadius;
      let densityRayleigh = exp(-sampleAltitude / rayleighScaleHeight);
      let densityMie = exp(-sampleAltitude / mieScaleHeight);
      opticalDepthRayleigh += densityRayleigh * stepLength;
      opticalDepthMie += densityMie * stepLength;
      let ozoneDensity = max(1.0 - abs(sampleAltitude - ozonePeakAltitude) / ozoneHalfWidth, 0.0);
      opticalDepthOzone += ozoneDensity * stepLength;
      let viewTransmittance = exp(
        -betaRayleigh * opticalDepthRayleigh -
        vec3<f32>((betaMie + mieAbsorption) * opticalDepthMie) -
        ozoneAbsorption * opticalDepthOzone
      );
      let sunTransmittance = sampleTransmittance(dot(radialUp, sunDirection), sampleAltitude, atmosphereHeight);
      let source = betaRayleigh * (densityRayleigh * phaseRayleigh) +
        vec3<f32>(betaMie * densityMie * phaseMie);
      rayRadiance += viewTransmittance * sunTransmittance * source * solarIrradiance * stepLength;
    }
    averageFirstOrderRadiance += rayRadiance;
  }

  averageFirstOrderRadiance /= f32(directionCount);
  textureStore(
    multiScatteringOutput,
    vec2<i32>(gid.xy),
    vec4<f32>(max(averageFirstOrderRadiance, vec3<f32>(0.0)), 1.0)
  );
}
