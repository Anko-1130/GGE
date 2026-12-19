const AIR_IOR = 1.000277;
const FRAUNHOFER_F_UM = 0.48613;
const FRAUNHOFER_D_UM = 0.58756;
const FRAUNHOFER_C_UM = 0.65627;
const EPSILON = 1e-8;

function vector3(value, label, { nonNegative = false } = {}) {
  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== 3 ||
      Array.from(value).some(component =>
        !Number.isFinite(component) || !Number.isFinite(Math.fround(component)) ||
        (nonNegative && component < 0)
      )) {
    throw new TypeError(label + " must be a finite " + (nonNegative ? "non-negative " : "") + "float32 vec3.");
  }
  return Array.from(value);
}

function finiteRange(value, label, min, max) {
  if (!Number.isFinite(value) || value < min || value > max || !Number.isFinite(Math.fround(value))) {
    throw new RangeError(label + " must be finite and in [" + min + ", " + max + "].");
  }
  return value;
}

function normalize(value) {
  const length = Math.hypot(value[0], value[1], value[2]);
  if (!(length > EPSILON)) throw new RangeError("Optical ray direction cannot be zero.");
  return value.map(component => component / length);
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function add(a, b) {
  return a.map((value, index) => value + b[index]);
}

function scale(a, value) {
  return a.map(component => component * value);
}

function subtract(a, b) {
  return a.map((value, index) => value - b[index]);
}

function reflect(direction, normal) {
  return normalize(subtract(direction, scale(normal, 2 * dot(direction, normal))));
}

function cauchyCoefficients(iorD, abbeNumber) {
  const dispersion = (iorD - 1) / abbeNumber;
  const b = dispersion / (1 / (FRAUNHOFER_F_UM ** 2) - 1 / (FRAUNHOFER_C_UM ** 2));
  const a = iorD - b / (FRAUNHOFER_D_UM ** 2);
  return [a, b];
}

export function evaluateLensRefractiveIndex(surface, wavelengthNm, side = "after") {
  if (!surface || typeof surface !== "object") throw new TypeError("A lens surface is required.");
  if (side !== "before" && side !== "after") throw new RangeError("Lens medium side must be before or after.");
  finiteRange(wavelengthNm, "Optical wavelength", 360, 830);
  const wavelengthUm = wavelengthNm * 0.001;
  const ior = side === "before" ? surface.iorBefore : surface.iorAfter;
  const abbeNumber = side === "before" ? surface.abbeBefore : surface.abbeAfter;
  if (ior === 1) return AIR_IOR;
  const [a, b] = cauchyCoefficients(ior, abbeNumber);
  return a + b / (wavelengthUm * wavelengthUm);
}

export function evaluateLensSurfaceSag(surface, x, y) {
  if (!surface || typeof surface !== "object" || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new TypeError("Lens surface sag requires a surface and finite local coordinates.");
  }
  const radius = Math.hypot(x, y);
  if (radius > surface.apertureRadius) return null;
  const curvatureRadius = surface.curvatureRadius;
  if (Math.abs(curvatureRadius) < EPSILON) return 0;
  const curvature = 1 / curvatureRadius;
  const r2 = radius * radius;
  const conicTerm = 1 - (1 + surface.conicConstant) * curvature * curvature * r2;
  if (conicTerm < 0) return null;
  const root = Math.sqrt(conicTerm);
  const denominator = 1 + root;
  if (denominator <= EPSILON) return null;
  return curvature * r2 / denominator +
    surface.asphereA4 * r2 * r2 +
    surface.asphereA6 * r2 * r2 * r2;
}

export function evaluateLensSurfaceNormal(surface, x, y) {
  const radius = Math.hypot(x, y);
  if (radius > surface.apertureRadius) return null;
  if (Math.abs(surface.curvatureRadius) < EPSILON) return [0, 0, 1];
  const curvature = 1 / surface.curvatureRadius;
  const conicTerm = 1 - (1 + surface.conicConstant) * curvature * curvature * radius * radius;
  if (conicTerm <= 0) return null;
  const root = Math.sqrt(conicTerm);
  const derivative = curvature * radius / root +
    4 * surface.asphereA4 * radius ** 3 +
    6 * surface.asphereA6 * radius ** 5;
  const radialScale = radius > EPSILON ? derivative / radius : 0;
  return normalize([-x * radialScale, -y * radialScale, 1]);
}

export function evaluateFresnelReflectance(cosIncident, nIncident, nTransmitted) {
  finiteRange(cosIncident, "Fresnel incident cosine", 0, 1);
  finiteRange(nIncident, "Incident refractive index", 1, 3);
  finiteRange(nTransmitted, "Transmitted refractive index", 1, 3);
  const sinTransmittedSquared =
    (nIncident / nTransmitted) ** 2 * Math.max(1 - cosIncident * cosIncident, 0);
  if (sinTransmittedSquared >= 1) return 1;
  const cosTransmitted = Math.sqrt(Math.max(1 - sinTransmittedSquared, 0));
  const rsDenominator = nIncident * cosIncident + nTransmitted * cosTransmitted;
  const rpDenominator = nTransmitted * cosIncident + nIncident * cosTransmitted;
  if (Math.abs(rsDenominator) < EPSILON || Math.abs(rpDenominator) < EPSILON) return 1;
  const rs = ((nIncident * cosIncident - nTransmitted * cosTransmitted) / rsDenominator) ** 2;
  const rp = ((nTransmitted * cosIncident - nIncident * cosTransmitted) / rpDenominator) ** 2;
  return Math.max(0, Math.min(1, 0.5 * (rs + rp)));
}

export function refractOpticalRay(direction, normal, nIncident, nTransmitted) {
  const incidentDirection = normalize(direction);
  let facingNormal = normalize(normal);
  let cosineIncident = -dot(incidentDirection, facingNormal);
  if (cosineIncident < 0) {
    facingNormal = scale(facingNormal, -1);
    cosineIncident = -dot(incidentDirection, facingNormal);
  }
  const eta = nIncident / nTransmitted;
  const sinTransmittedSquared = eta * eta * Math.max(1 - cosineIncident * cosineIncident, 0);
  if (sinTransmittedSquared >= 1) {
    return Object.freeze({
      direction: Object.freeze(reflect(incidentDirection, facingNormal)),
      reflectance: 1,
      totalInternalReflection: true
    });
  }
  const cosineTransmitted = Math.sqrt(Math.max(1 - sinTransmittedSquared, 0));
  const transmitted = add(
    scale(incidentDirection, eta),
    scale(facingNormal, eta * cosineIncident - cosineTransmitted)
  );
  return Object.freeze({
    direction: Object.freeze(normalize(transmitted)),
    reflectance: evaluateFresnelReflectance(cosineIncident, nIncident, nTransmitted),
    totalInternalReflection: false
  });
}

function intersectLensSurface(ray, surface) {
  if (Math.abs(ray.direction[2]) < 1e-8) return null;
  const sagAt = (point) => evaluateLensSurfaceSag(surface, point[0], point[1]);
  let t = (surface.vertexZ - ray.origin[2]) / ray.direction[2];
  if (!(t > 1e-7)) return null;
  for (let iteration = 0; iteration < 16; iteration += 1) {
    const point = add(ray.origin, scale(ray.direction, t));
    const sag = sagAt(point);
    if (sag === null) return null;
    const radius = Math.hypot(point[0], point[1]);
    const normal = evaluateLensSurfaceNormal(surface, point[0], point[1]);
    if (!normal) return null;
    const functionValue = point[2] - surface.vertexZ - sag;
    const derivative = dot(ray.direction, normal) / Math.max(normal[2], 1e-8);
    if (Math.abs(derivative) < 1e-8) return null;
    const delta = functionValue / derivative;
    t -= delta;
    if (!(t > 1e-7) || !Number.isFinite(t)) return null;
    if (Math.abs(delta) < 1e-7) break;
    if (iteration === 15) return null;
    if (radius > surface.apertureRadius) return null;
  }
  const point = add(ray.origin, scale(ray.direction, t));
  const normal = evaluateLensSurfaceNormal(surface, point[0], point[1]);
  if (!normal || Math.hypot(point[0], point[1]) > surface.apertureRadius) return null;
  return { distance: t, position: point, normal };
}

function absorptionAlong(surface, distance, channel) {
  return Math.exp(-surface.absorptionPerMm[channel] * Math.max(distance, 0));
}

function interact(ray, surface, nIncident, nTransmitted, wavelengthNm, mode, mediumSurface) {
  const hit = intersectLensSurface(ray, surface);
  if (!hit) return null;
  let normal = hit.normal;
  if (dot(ray.direction, normal) > 0) normal = scale(normal, -1);
  const cosine = Math.max(0, -dot(ray.direction, normal));
  const refraction = refractOpticalRay(ray.direction, normal, nIncident, nTransmitted);
  const coating = surface.coatingReflectance;
  const reflectance = refraction.totalInternalReflection
    ? 1
    : Math.min(1, refraction.reflectance + coating);
  const nextDirection = mode === "reflect"
    ? reflect(ray.direction, normal)
    : refraction.direction;
  if (mode === "transmit" && refraction.totalInternalReflection) return null;
  return {
    ray: {
      origin: add(hit.position, scale(nextDirection, 1e-5)),
      direction: nextDirection
    },
    reflectance,
    cosine,
    attenuation: mediumSurface
      ? mediumSurface.absorptionPerMm.map((_, channel) =>
        absorptionAlong(mediumSurface, hit.distance, channel)
      )
      : [1, 1, 1]
  };
}

function surfaceMedium(surface, wavelengthNm, side) {
  return evaluateLensRefractiveIndex(surface, wavelengthNm, side);
}

/**
 * Traces the reciprocal two-interface reflection path for an adjacent surface
 * pair. The result maps a sensor coordinate to its source-image coordinate and
 * carries the wavelength-specific Fresnel/absorption energy.
 */
export function traceLensGhostRay(lensSystem, sensorUV, pairIndex, wavelengthNm, {
  horizontalFovRadians = lensSystem.horizontalFovRadians,
  verticalFovRadians = lensSystem.verticalFovRadians
} = {}) {
  if (!lensSystem || !Array.isArray(lensSystem.surfaces) ||
      !Array.isArray(sensorUV) || sensorUV.length !== 2 ||
      sensorUV.some(value => !Number.isFinite(value) || value < 0 || value > 1) ||
      !Number.isSafeInteger(pairIndex) || pairIndex < 0 || pairIndex >= lensSystem.surfaces.length - 1) {
    throw new TypeError("Lens ghost trace arguments are invalid.");
  }
  finiteRange(wavelengthNm, "Lens ghost wavelength", 360, 830);
  const surfaces = lensSystem.surfaces;
  const frontIndex = pairIndex;
  const backIndex = pairIndex + 1;
  const sensorX = (sensorUV[0] - 0.5) * lensSystem.sensorWidthMm;
  const sensorY = (0.5 - sensorUV[1]) * lensSystem.sensorHeightMm;
  const sensorZ = surfaces[surfaces.length - 1].vertexZ + lensSystem.backDistanceMm;
  let ray = {
    origin: [sensorX, sensorY, sensorZ],
    direction: normalize([
      -sensorX / lensSystem.focalLengthMm,
      -sensorY / lensSystem.focalLengthMm,
      -1
    ])
  };
  let energy = 1;
  const apply = (surfaceIndex, nIncident, nTransmitted, mode, mediumIndex) => {
    const result = interact(
      ray,
      surfaces[surfaceIndex],
      nIncident,
      nTransmitted,
      wavelengthNm,
      mode,
      mediumIndex >= 0 ? surfaces[mediumIndex] : null
    );
    if (!result) return false;
    ray = result.ray;
    energy *= mode === "reflect" ? result.reflectance : 1 - result.reflectance;
    energy *= result.attenuation[
      wavelengthNm < 500 ? 2 : wavelengthNm > 600 ? 0 : 1
    ];
    return energy > 1e-12;
  };

  // Reverse-transmit through the image-side elements to the first ghost interface.
  for (let index = surfaces.length - 1; index >= backIndex; index -= 1) {
    const nFrom = surfaceMedium(surfaces[index], wavelengthNm, "after");
    const nTo = surfaceMedium(surfaces[index], wavelengthNm, "before");
    if (!apply(index, nFrom, nTo, "transmit", index)) return null;
  }
  // First internal reflection: approach the scene-side element from within glass.
  const frontAfterN = surfaceMedium(surfaces[frontIndex], wavelengthNm, "after");
  const frontBeforeN = surfaceMedium(surfaces[frontIndex], wavelengthNm, "before");
  if (!apply(frontIndex, frontAfterN, frontBeforeN, "reflect", frontIndex)) return null;
  // The reflected ray returns to the image-side element and is reflected again.
  const backBeforeN = surfaceMedium(surfaces[backIndex], wavelengthNm, "before");
  const backAfterN = surfaceMedium(surfaces[backIndex], wavelengthNm, "after");
  if (!apply(backIndex, backBeforeN, backAfterN, "reflect", frontIndex)) return null;
  // It now exits through the scene-side element and the remaining front group.
  for (let index = frontIndex; index >= 0; index -= 1) {
    const nFrom = surfaceMedium(surfaces[index], wavelengthNm, "after");
    const nTo = surfaceMedium(surfaces[index], wavelengthNm, "before");
    if (!apply(index, nFrom, nTo, "transmit", index)) return null;
  }

  if (!(ray.direction[2] < -1e-6) || !(energy > 0)) return null;
  const tangentX = ray.direction[0] / -ray.direction[2];
  const tangentY = ray.direction[1] / -ray.direction[2];
  const sourceU = 0.5 + tangentX / (2 * Math.tan(horizontalFovRadians * 0.5));
  const sourceV = 0.5 - tangentY / (2 * Math.tan(verticalFovRadians * 0.5));
  if (![sourceU, sourceV].every(Number.isFinite) ||
      sourceU < 0 || sourceU > 1 || sourceV < 0 || sourceV > 1) return null;
  return Object.freeze({
    uv: Object.freeze([sourceU, sourceV]),
    energy,
    direction: Object.freeze([...ray.direction])
  });
}

export function createLensSystem(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Lens system options must be an object.");
  }
  const source = options.surfaces;
  if (!Array.isArray(source) || source.length < 2 || source.length > 16) {
    throw new RangeError("Lens system requires between 2 and 16 sequential optical surfaces.");
  }
  const surfaces = source.map((value, index) => {
    if (!value || typeof value !== "object") throw new TypeError("Lens surface " + index + " must be an object.");
    const vertexZ = finiteRange(value.vertexZ, "Lens vertexZ", -1e5, 1e5);
    const curvatureRadius = finiteRange(value.curvatureRadius ?? 0, "Lens curvature radius", -1e6, 1e6);
    const apertureRadius = finiteRange(value.apertureRadius, "Lens aperture radius", 0.1, 100);
    const iorBefore = finiteRange(value.iorBefore ?? 1, "Lens incident-medium refractive index", 1, 2.5);
    const iorAfter = finiteRange(value.iorAfter ?? iorBefore, "Lens transmitted-medium refractive index", 1, 2.5);
    const abbeBefore = finiteRange(value.abbeBefore ?? value.abbeNumber ?? 60, "Lens incident-medium Abbe number", 5, 200);
    const abbeAfter = finiteRange(value.abbeAfter ?? value.abbeNumber ?? 60, "Lens transmitted-medium Abbe number", 5, 200);
    const conicConstant = finiteRange(value.conicConstant ?? 0, "Lens conic constant", -10, 10);
    const asphereA4 = finiteRange(value.asphereA4 ?? 0, "Lens asphere A4", -1e-3, 1e-3);
    const asphereA6 = finiteRange(value.asphereA6 ?? 0, "Lens asphere A6", -1e-5, 1e-5);
    const coatingReflectance = finiteRange(value.coatingReflectance ?? 0, "Lens coating reflectance", 0, 1);
    const absorptionPerMm = Object.freeze(vector3(
      value.absorptionPerMm ?? [0, 0, 0],
      "Lens absorption coefficient",
      { nonNegative: true }
    ));
    return Object.freeze({
      vertexZ, curvatureRadius, apertureRadius, iorBefore, iorAfter,
      abbeBefore, abbeAfter, abbeNumber: abbeAfter,
      conicConstant, asphereA4, asphereA6, coatingReflectance, absorptionPerMm
    });
  });
  if (Math.abs(surfaces[0].iorBefore - 1) > 1e-5 ||
      Math.abs(surfaces[surfaces.length - 1].iorAfter - 1) > 1e-5) {
    throw new RangeError("The object and sensor-side media must be air (IOR 1).");
  }
  for (let index = 1; index < surfaces.length; index += 1) {
    if (surfaces[index].vertexZ <= surfaces[index - 1].vertexZ) {
      throw new RangeError("Lens surfaces must be ordered by strictly increasing vertexZ.");
    }
    const previous = surfaces[index - 1];
    const current = surfaces[index];
    if (Math.abs(previous.iorAfter - current.iorBefore) > 1e-6 ||
        Math.abs(previous.abbeAfter - current.abbeBefore) > 1e-6) {
      throw new RangeError("The refractive medium between surfaces must have matching IOR and Abbe dispersion.");
    }
  }
  const sensorWidthMm = finiteRange(options.sensorWidthMm ?? 36, "Lens sensor width", 1, 100);
  const sensorHeightMm = finiteRange(options.sensorHeightMm ?? 24, "Lens sensor height", 1, 100);
  const focalLengthMm = finiteRange(options.focalLengthMm ?? 50, "Lens focal length", 4, 600);
  const backDistanceMm = finiteRange(options.backDistanceMm ?? 8, "Lens back distance", 0.1, 100);
  const lutResolution = options.lutResolution ?? 32;
  if (!Number.isSafeInteger(lutResolution) || lutResolution < 8 || lutResolution > 128) {
    throw new RangeError("Lens ghost LUT resolution must be an integer in [8, 128].");
  }
  return Object.freeze({
    surfaces: Object.freeze(surfaces),
    sensorWidthMm,
    sensorHeightMm,
    focalLengthMm,
    backDistanceMm,
    lutResolution
  });
}

export function createLensGhostLUT(lensSystem, {
  horizontalFovRadians,
  verticalFovRadians,
  wavelengthsNm = [650, 550, 450]
} = {}) {
  if (!lensSystem || !Array.isArray(lensSystem.surfaces) ||
      !Number.isFinite(horizontalFovRadians) || horizontalFovRadians <= 0 || horizontalFovRadians >= Math.PI ||
      !Number.isFinite(verticalFovRadians) || verticalFovRadians <= 0 || verticalFovRadians >= Math.PI ||
      !Array.isArray(wavelengthsNm) || wavelengthsNm.length !== 3) {
    throw new TypeError("Lens ghost LUT requires a lens system, valid camera FOV and RGB wavelengths.");
  }
  const width = lensSystem.lutResolution;
  const height = lensSystem.lutResolution;
  const depth = lensSystem.surfaces.length - 1;
  const channelData = wavelengthsNm.map((wavelength, channel) => {
    finiteRange(wavelength, "Lens ghost wavelength " + channel, 360, 830);
    const data = new Float32Array(width * height * depth * 4);
    for (let pair = 0; pair < depth; pair += 1) {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const u = (x + 0.5) / width;
          const v = (y + 0.5) / height;
          const ray = traceLensGhostRay(lensSystem, [u, v], pair, wavelength, {
            horizontalFovRadians,
            verticalFovRadians
          });
          const offset = ((pair * height + y) * width + x) * 4;
          data[offset] = ray?.uv[0] ?? 0.5;
          data[offset + 1] = ray?.uv[1] ?? 0.5;
          data[offset + 2] = ray?.energy ?? 0;
          data[offset + 3] = 1;
        }
      }
    }
    return data;
  });
  return Object.freeze({ width, height, depth, channelData });
}
