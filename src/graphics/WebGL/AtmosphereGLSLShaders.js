export const ATMOSPHERE_FULLSCREEN_VERTEX = `in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export const ATMOSPHERE_TRANSMITTANCE_FRAGMENT = `precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;

uniform float uGroundRadius;
uniform float uTopRadius;
uniform float uRayleighScaleHeight;
uniform float uMieScaleHeight;
uniform vec3 uRayleighScattering;
uniform float uMieScattering;
uniform vec3 uOzoneAbsorption;
uniform float uOzonePeakAltitude;
uniform float uOzoneHalfWidth;
uniform float uMieAbsorption;
uniform int uIntegrationSteps;

float distanceToOuterAtmosphere(float radius, float mu, float topRadius) {
  float discriminant = radius * radius * (mu * mu - 1.0) + topRadius * topRadius;
  if (discriminant <= 0.0) return 0.0;
  return max(0.0, -radius * mu + sqrt(discriminant));
}
bool hitsGroundBeforeAtmosphere(float radius, float mu, float groundRadius, float atmosphereDistance) {
  if (mu >= 0.0) return false;
  float discriminant = radius * radius * (mu * mu - 1.0) + groundRadius * groundRadius;
  if (discriminant <= 0.0) return false;
  float groundDistance = -radius * mu - sqrt(discriminant);
  return groundDistance > 0.0 && groundDistance < atmosphereDistance;
}
void main() {
  float mu = clamp(vUv.x * 2.0 - 1.0, -1.0, 1.0);
  float altitude = vUv.y * (uTopRadius - uGroundRadius);
  float radius = uGroundRadius + altitude;
  float rayDistance = distanceToOuterAtmosphere(radius, mu, uTopRadius);
  if (rayDistance <= 0.0 ||
      hitsGroundBeforeAtmosphere(radius, mu, uGroundRadius, rayDistance)) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  float stepLength = rayDistance / float(max(uIntegrationSteps, 1));
  float opticalDepthRayleigh = 0.0;
  float opticalDepthMie = 0.0;
  float opticalDepthOzone = 0.0;
  for (int stepIndex = 0; stepIndex < 256; ++stepIndex) {
    if (stepIndex >= uIntegrationSteps) break;
    float distance = (float(stepIndex) + 0.5) * stepLength;
    float sampleRadius = sqrt(
      radius * radius + distance * distance + 2.0 * radius * distance * mu
    );
    float sampleAltitude = max(0.0, sampleRadius - uGroundRadius);
    opticalDepthRayleigh += exp(-sampleAltitude / uRayleighScaleHeight) * stepLength;
    opticalDepthMie += exp(-sampleAltitude / uMieScaleHeight) * stepLength;
    float ozoneDensity = max(
      1.0 - abs(sampleAltitude - uOzonePeakAltitude) / uOzoneHalfWidth,
      0.0
    );
    opticalDepthOzone += ozoneDensity * stepLength;
  }
  vec3 opticalDepth =
    uRayleighScattering * opticalDepthRayleigh +
    vec3((uMieScattering + uMieAbsorption) * opticalDepthMie) +
    uOzoneAbsorption * opticalDepthOzone;
  fragColor = vec4(exp(-opticalDepth), 1.0);
}`;

export const ATMOSPHERE_MULTI_SCATTERING_FRAGMENT = `precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tTransmittance;
uniform float uGroundRadius;
uniform float uTopRadius;
uniform float uRayleighScaleHeight;
uniform float uMieScaleHeight;
uniform vec3 uRayleighScattering;
uniform float uMieScattering;
uniform float uSolarIrradiance;
uniform float uMieG;
uniform vec3 uOzoneAbsorption;
uniform float uOzonePeakAltitude;
uniform float uOzoneHalfWidth;
uniform float uMieAbsorption;
uniform int uDirectionSamples;
uniform int uPathSteps;

const float PI = 3.141592653589793;
const float GOLDEN_ANGLE = 2.399963229728653;

float distanceToTop(float radius, float mu, float topRadius) {
  float discriminant = radius * radius * (mu * mu - 1.0) + topRadius * topRadius;
  if (discriminant <= 0.0) return 0.0;
  return max(0.0, -radius * mu + sqrt(discriminant));
}
float distanceToGround(float radius, float mu, float groundRadius) {
  if (mu >= 0.0) return 1e30;
  float discriminant = radius * radius * (mu * mu - 1.0) + groundRadius * groundRadius;
  if (discriminant <= 0.0) return 1e30;
  float distance = -radius * mu - sqrt(discriminant);
  return distance > 0.0 ? distance : 1e30;
}
vec3 sampleTransmittance(float mu, float altitude, float atmosphereHeight) {
  vec2 uv = vec2(
    clamp(mu * 0.5 + 0.5, 0.0, 1.0),
    clamp(altitude / atmosphereHeight, 0.0, 1.0)
  );
  return max(texture(tTransmittance, uv).rgb, vec3(0.0));
}
float rayleighPhase(float cosine) {
  return 3.0 * (1.0 + cosine * cosine) / (16.0 * PI);
}
float miePhase(float cosine, float g) {
  float g2 = g * g;
  float denominator = max(1.0 + g2 - 2.0 * g * cosine, 1e-5);
  return (1.0 - g2) / (4.0 * PI * pow(denominator, 1.5));
}
void main() {
  float groundRadius = uGroundRadius;
  float topRadius = uTopRadius;
  float atmosphereHeight = topRadius - groundRadius;
  float sunMu = clamp(vUv.x * 2.0 - 1.0, -1.0, 1.0);
  float altitude = vUv.y * atmosphereHeight;
  float radius = groundRadius + altitude;
  vec3 sunDirection = normalize(vec3(sqrt(max(1.0 - sunMu * sunMu, 0.0)), sunMu, 0.0));
  vec3 averageFirstOrderRadiance = vec3(0.0);

  for (int rayIndex = 0; rayIndex < 128; ++rayIndex) {
    if (rayIndex >= uDirectionSamples) break;
    float z = 1.0 - 2.0 * (float(rayIndex) + 0.5) / float(uDirectionSamples);
    float radial = sqrt(max(1.0 - z * z, 0.0));
    float phi = GOLDEN_ANGLE * float(rayIndex);
    vec3 direction = vec3(radial * cos(phi), z, radial * sin(phi));
    float topDistance = distanceToTop(radius, direction.y, topRadius);
    float groundDistance = distanceToGround(radius, direction.y, groundRadius);
    float rayDistance = min(topDistance, groundDistance);
    if (rayDistance <= 0.0) continue;

    float stepLength = rayDistance / float(max(uPathSteps, 1));
    float opticalDepthRayleigh = 0.0;
    float opticalDepthMie = 0.0;
    float opticalDepthOzone = 0.0;
    vec3 rayRadiance = vec3(0.0);
    float cosineScattering = clamp(dot(-direction, sunDirection), -1.0, 1.0);
    float phaseRayleigh = rayleighPhase(cosineScattering);
    float phaseMie = miePhase(cosineScattering, uMieG);

    for (int stepIndex = 0; stepIndex < 32; ++stepIndex) {
      if (stepIndex >= uPathSteps) break;
      float distance = (float(stepIndex) + 0.5) * stepLength;
      vec3 samplePosition = vec3(0.0, radius, 0.0) + direction * distance;
      float sampleRadius = max(length(samplePosition), groundRadius);
      float sampleAltitude = sampleRadius - groundRadius;
      vec3 radialUp = samplePosition / sampleRadius;
      float densityRayleigh = exp(-sampleAltitude / uRayleighScaleHeight);
      float densityMie = exp(-sampleAltitude / uMieScaleHeight);
      opticalDepthRayleigh += densityRayleigh * stepLength;
      opticalDepthMie += densityMie * stepLength;
      float ozoneDensity = max(
        1.0 - abs(sampleAltitude - uOzonePeakAltitude) / uOzoneHalfWidth,
        0.0
      );
      opticalDepthOzone += ozoneDensity * stepLength;
      vec3 viewTransmittance = exp(
        -uRayleighScattering * opticalDepthRayleigh -
        vec3((uMieScattering + uMieAbsorption) * opticalDepthMie) -
        uOzoneAbsorption * opticalDepthOzone
      );
      vec3 sunTransmittance = sampleTransmittance(
        dot(radialUp, sunDirection), sampleAltitude, atmosphereHeight
      );
      vec3 source =
        uRayleighScattering * (densityRayleigh * phaseRayleigh) +
        vec3(uMieScattering * densityMie * phaseMie);
      rayRadiance += viewTransmittance * sunTransmittance *
        source * uSolarIrradiance * stepLength;
    }
    averageFirstOrderRadiance += rayRadiance;
  }

  averageFirstOrderRadiance /= float(max(uDirectionSamples, 1));
  fragColor = vec4(max(averageFirstOrderRadiance, vec3(0.0)), 1.0);
}`;

export const ATMOSPHERE_SKY_VIEW_FRAGMENT = `precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tTransmittance;
uniform sampler2D tMultiScattering;
uniform vec3 uSunDirection;
uniform vec3 uSolarSpectrum;
uniform float uGroundRadius;
uniform float uTopRadius;
uniform float uCameraAltitude;
uniform float uRayleighScaleHeight;
uniform vec3 uRayleighScattering;
uniform float uMieScattering;
uniform float uMieScaleHeight;
uniform float uSolarIrradiance;
uniform float uMieG;
uniform float uGroundAlbedo;
uniform vec3 uOzoneAbsorption;
uniform float uOzonePeakAltitude;
uniform float uOzoneHalfWidth;
uniform float uMieAbsorption;
uniform float uMoonPhase;
uniform float uAirglowIntensity;
uniform float uAuroraIntensity;
uniform float uLightPollution;
uniform float uStarIntensity;
uniform float uGalacticIntensity;
uniform float uZodiacalIntensity;
uniform float uTimeSeconds;
uniform int uIntegrationSteps;

const float PI = 3.141592653589793;
float distanceToTop(float radius, float mu, float topRadius) {
  float discriminant = radius * radius * (mu * mu - 1.0) + topRadius * topRadius;
  if (discriminant <= 0.0) return 0.0;
  return max(0.0, -radius * mu + sqrt(discriminant));
}
float distanceToGround(float radius, float mu, float groundRadius) {
  if (mu >= 0.0) return 1e30;
  float discriminant = radius * radius * (mu * mu - 1.0) + groundRadius * groundRadius;
  if (discriminant <= 0.0) return 1e30;
  float distance = -radius * mu - sqrt(discriminant);
  return distance > 0.0 ? distance : 1e30;
}
vec3 sampleTransmittance(float mu, float altitude, float atmosphereHeight) {
  vec2 uv = vec2(
    clamp(mu * 0.5 + 0.5, 0.0, 1.0),
    clamp(altitude / atmosphereHeight, 0.0, 1.0)
  );
  return max(texture(tTransmittance, uv).rgb, vec3(0.0));
}
float rayleighPhase(float cosine) {
  return 3.0 * (1.0 + cosine * cosine) / (16.0 * PI);
}
float miePhase(float cosine, float g) {
  float g2 = g * g;
  float denominator = max(1.0 + g2 - 2.0 * g * cosine, 1e-5);
  return (1.0 - g2) / (4.0 * PI * pow(denominator, 1.5));
}
float smooth01(float value) {
  float t = clamp(value, 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
float smoothEdges(float edge0, float edge1, float value) {
  return smooth01((value - edge0) / (edge1 - edge0));
}
void main() {
  float groundRadius = uGroundRadius;
  float topRadius = uTopRadius;
  float atmosphereHeight = topRadius - groundRadius;
  float azimuth = (vUv.x - 0.5) * (2.0 * PI);
  float mu = clamp(cos(vUv.y * PI), -1.0, 1.0);
  float horizontal = sqrt(max(0.0, 1.0 - mu * mu));
  vec3 viewDirection = normalize(vec3(
    horizontal * cos(azimuth), mu, horizontal * sin(azimuth)
  ));
  vec3 sunDirection = normalize(uSunDirection);
  float cosineScattering = clamp(dot(viewDirection, sunDirection), -1.0, 1.0);
  float cameraRadius = groundRadius + clamp(uCameraAltitude, 0.0, atmosphereHeight);
  float topDistance = distanceToTop(cameraRadius, mu, topRadius);
  float groundDistance = distanceToGround(cameraRadius, mu, groundRadius);
  float rayDistance = min(topDistance, groundDistance);
  if (rayDistance <= 0.0) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  float stepLength = rayDistance / float(max(uIntegrationSteps, 1));
  float opticalDepthRayleigh = 0.0;
  float opticalDepthMie = 0.0;
  float opticalDepthOzone = 0.0;
  vec3 radiance = vec3(0.0);
  vec3 sunRayleigh = uRayleighScattering *
    (rayleighPhase(cosineScattering) * uSolarIrradiance) * uSolarSpectrum;
  vec3 sunMie = vec3(uMieScattering * miePhase(cosineScattering, uMieG) *
    uSolarIrradiance) * uSolarSpectrum;

  for (int stepIndex = 0; stepIndex < 256; ++stepIndex) {
    if (stepIndex >= uIntegrationSteps) break;
    float distance = (float(stepIndex) + 0.5) * stepLength;
    vec3 samplePosition = vec3(0.0, cameraRadius, 0.0) + viewDirection * distance;
    float sampleRadius = max(length(samplePosition), groundRadius);
    float sampleAltitude = sampleRadius - groundRadius;
    vec3 radialUp = samplePosition / sampleRadius;
    float sunMu = dot(radialUp, sunDirection);
    float densityRayleigh = exp(-sampleAltitude / uRayleighScaleHeight);
    float densityMie = exp(-sampleAltitude / uMieScaleHeight);
    opticalDepthRayleigh += densityRayleigh * stepLength;
    opticalDepthMie += densityMie * stepLength;
    float ozoneDensity = max(
      1.0 - abs(sampleAltitude - uOzonePeakAltitude) / uOzoneHalfWidth,
      0.0
    );
    opticalDepthOzone += ozoneDensity * stepLength;

    vec3 viewTransmittance = exp(
      -uRayleighScattering * opticalDepthRayleigh -
      vec3((uMieScattering + uMieAbsorption) * opticalDepthMie) -
      uOzoneAbsorption * opticalDepthOzone
    );
    vec3 sunTransmittance = sampleTransmittance(sunMu, sampleAltitude, atmosphereHeight);
    vec3 scattering = sunRayleigh * densityRayleigh + sunMie * densityMie;
    vec2 multipleUV = vec2(
      clamp(sunMu * 0.5 + 0.5, 0.0, 1.0),
      clamp(sampleAltitude / atmosphereHeight, 0.0, 1.0)
    );
    vec3 averageMultipleRadiance = max(texture(tMultiScattering, multipleUV).rgb, vec3(0.0));
    vec3 multipleScattering = (
      uRayleighScattering * densityRayleigh +
      vec3(uMieScattering * densityMie)
    ) * averageMultipleRadiance * (4.0 * PI) * uSolarSpectrum;
    radiance += viewTransmittance *
      (sunTransmittance * scattering + multipleScattering) * stepLength;
  }

  if (groundDistance < topDistance && groundDistance < 1e29) {
    vec3 groundPosition = vec3(0.0, cameraRadius, 0.0) + viewDirection * groundDistance;
    float groundRadiusAtHit = max(length(groundPosition), groundRadius);
    vec3 groundNormal = groundPosition / groundRadiusAtHit;
    float groundSunMu = max(dot(groundNormal, sunDirection), 0.0);
    if (groundSunMu > 0.0) {
      vec3 groundSunTransmittance = sampleTransmittance(groundSunMu, 0.0, atmosphereHeight);
      vec3 groundRadiance = vec3(uGroundAlbedo / PI) *
        uSolarIrradiance * groundSunMu * groundSunTransmittance * uSolarSpectrum;
      vec3 viewTransmittance = exp(
        -uRayleighScattering * opticalDepthRayleigh -
        vec3((uMieScattering + uMieAbsorption) * opticalDepthMie) -
        uOzoneAbsorption * opticalDepthOzone
      );
      radiance += viewTransmittance * groundRadiance;
    }
  }

  float solarAngularRadius = 0.00465;
  float solarCosine = dot(viewDirection, sunDirection);
  float solarEdge = smoothstep(
    cos(solarAngularRadius + 0.0015),
    cos(solarAngularRadius - 0.0015),
    solarCosine
  );
  float solarDisc = min(
    uSolarIrradiance / (PI * solarAngularRadius * solarAngularRadius),
    60000.0
  );
  float solarVisible = (sunDirection.y > 0.0 && mu > 0.0 && groundDistance > topDistance) ? 1.0 : 0.0;
  radiance += uSolarSpectrum * solarDisc * solarEdge * solarVisible;

  float nightFactor = 1.0 - smoothEdges(-0.18, 0.02, sunDirection.y);
  float aboveHorizon = smoothEdges(-0.025, 0.025, mu);
  vec2 pixelPosition = gl_FragCoord.xy;

  uvec2 starCell = uvec2(floor(pixelPosition / 4.0));
  uint hashInput = starCell.x * 1973u + starCell.y * 9277u + 0x68bc21ebu;
  uint hash = hashInput;
  hash = (hash ^ (hash >> 16u)) * 0x7feb352du;
  hash = (hash ^ (hash >> 15u)) * 0x846ca68bu;
  hash = hash ^ (hash >> 16u);
  float randomA = float(hash & 0x00ffffffu) / 16777216.0;
  float randomB = float((hash >> 8u) & 0x00ffffffu) / 16777216.0;
  float randomC = float((hash >> 16u) & 0x0000ffffu) / 65536.0;
  vec2 starPosition = vec2(starCell) * 4.0 + vec2(randomA, randomB) * 4.0;
  vec2 starDelta = pixelPosition - starPosition;
  float starProfile = exp(-dot(starDelta, starDelta) * 2.15);
  float starPresence = randomC > 0.963 ? 1.0 : 0.0;
  float starBrightness = 0.9 +
    pow(clamp((randomC - 0.963) / 0.037, 0.0, 1.0), 2.5) * 185.0;
  vec3 starColour = mix(
    vec3(0.54, 0.69, 1.0),
    vec3(1.0, 0.91, 0.76),
    fract(randomA * 71.3)
  );
  float starTwinkle = 0.94 + 0.06 *
    sin(uTimeSeconds * (0.25 + randomB * 0.7) + randomA * 31.0);
  radiance += starColour * starBrightness * starPresence * starProfile *
    starTwinkle * uStarIntensity * nightFactor * aboveHorizon;

  vec3 galacticPole = normalize(vec3(-0.867, 0.198, 0.456));
  float galacticLatitude = asin(clamp(dot(viewDirection, galacticPole), -1.0, 1.0));
  float galacticLongitude = atan(viewDirection.z, viewDirection.x);
  float galacticBand = exp(-pow(galacticLatitude / 0.17, 2.0));
  float cloudA = 0.5 + 0.5 * sin(
    galacticLongitude * 13.0 +
    sin(galacticLongitude * 3.0 + galacticLatitude * 12.0)
  );
  float cloudB = 0.5 + 0.5 * cos(galacticLongitude * 29.0 - galacticLatitude * 37.0);
  float dustLane = 0.5 + 0.5 * sin(galacticLongitude * 7.0 + galacticLatitude * 21.0);
  float galacticVariation = max(0.12 + 0.63 * cloudA + 0.25 * cloudB - 0.42 * dustLane, 0.0);
  vec3 galacticRadiance = vec3(0.035, 0.046, 0.13) * galacticVariation *
    galacticBand * uGalacticIntensity * nightFactor * aboveHorizon;
  radiance += galacticRadiance;

  vec3 eclipticPole = normalize(vec3(0.397, 0.205, 0.895));
  float eclipticLatitude = asin(clamp(dot(viewDirection, eclipticPole), -1.0, 1.0));
  float antiSolarAngle = acos(clamp(dot(viewDirection, -sunDirection), -1.0, 1.0));
  float zodiacalBand = exp(-pow(eclipticLatitude / 0.095, 2.0));
  float zodiacalCore = exp(-pow(antiSolarAngle / 0.72, 2.0));
  radiance += vec3(0.034, 0.028, 0.018) * uZodiacalIntensity *
    zodiacalBand * (0.12 + 0.88 * zodiacalCore) * nightFactor * aboveHorizon;

  float airglowBand = exp(-pow((mu - 0.16) / 0.19, 2.0));
  float airglowWave = 0.82 + 0.18 * sin(azimuth * 5.0 + uTimeSeconds * 0.013);
  radiance += vec3(0.018, 0.052, 0.024) * uAirglowIntensity *
    airglowBand * airglowWave * nightFactor * aboveHorizon;

  float auroraCentre = 0.22 +
    0.055 * sin(azimuth * 3.7 + uTimeSeconds * 0.021) +
    0.018 * sin(azimuth * 11.0 - uTimeSeconds * 0.014);
  float auroraCurtain = exp(-pow((mu - auroraCentre) / 0.052, 2.0));
  float auroraRay = 0.22 + 0.78 * pow(abs(sin(
    azimuth * 42.0 + 2.8 * sin(azimuth * 5.0 + uTimeSeconds * 0.008)
  )), 9.0);
  float auroraFold = 0.42 + 0.58 * pow(abs(sin(azimuth * 7.0 - uTimeSeconds * 0.01)), 2.0);
  vec3 auroraGreen = vec3(0.025, 0.72, 0.31);
  vec3 auroraViolet = vec3(0.31, 0.12, 0.68);
  vec3 auroraColour = mix(
    auroraGreen,
    auroraViolet,
    clamp(0.5 + 0.5 * sin(azimuth * 1.35 + mu * 8.0), 0.0, 1.0)
  );
  radiance += auroraColour * uAuroraIntensity * auroraCurtain *
    auroraRay * auroraFold * nightFactor * aboveHorizon;

  float pollutionHorizon = exp(-pow(max(mu, 0.0) / 0.22, 2.0));
  radiance += vec3(0.16, 0.065, 0.022) * uLightPollution *
    pollutionHorizon * nightFactor * aboveHorizon;

  vec3 moonAxis = cross(sunDirection, vec3(0.0, 0.0, 1.0));
  if (length(moonAxis) < 1e-4) {
    moonAxis = cross(sunDirection, vec3(1.0, 0.0, 0.0));
  }
  moonAxis = normalize(moonAxis);
  float phaseAngle = uMoonPhase * 2.0 * PI;
  vec3 moonDirection = normalize(sunDirection * cos(phaseAngle) + moonAxis * sin(phaseAngle));
  vec3 moonRight = normalize(cross(moonDirection, moonAxis));
  vec3 moonUp = normalize(cross(moonDirection, moonRight));
  float moonRadius = 0.0045;
  float moonX = dot(viewDirection, moonRight);
  float moonY = dot(viewDirection, moonUp);
  float moonRadialSquared = (moonX * moonX + moonY * moonY) /
    (sin(moonRadius) * sin(moonRadius));
  float moonEdge = 1.0 - smoothstep(0.94, 1.04, moonRadialSquared);
  float moonDepth = sqrt(max(1.0 - moonRadialSquared, 0.0));
  vec3 moonSurfaceNormal = normalize(
    moonDirection * moonDepth +
    moonRight * (moonX / max(sin(moonRadius), 1e-5)) +
    moonUp * (moonY / max(sin(moonRadius), 1e-5))
  );
  float lunarIllumination = max(dot(moonSurfaceNormal, -sunDirection), 0.0);
  float lunarPhaseEnergy = 0.5 * (1.0 - cos(phaseAngle));
  float craterPattern = 0.92 + 0.08 *
    sin(moonX * 3900.0 + sin(moonY * 1700.0)) *
    cos(moonY * 2700.0 - moonX * 900.0);
  float lunarSurface = 0.12 + 0.88 * lunarIllumination;
  vec3 moonRadiance = vec3(0.16, 0.18, 0.23) * lunarSurface *
    craterPattern * lunarPhaseEnergy * nightFactor * aboveHorizon * moonEdge;
  radiance += moonRadiance;

  fragColor = vec4(clamp(radiance, vec3(0.0), vec3(65000.0)), 1.0);
}`;
