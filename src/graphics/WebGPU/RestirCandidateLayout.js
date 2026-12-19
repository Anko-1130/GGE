export const RESTIR_SURFACE_STRIDE_BYTES = 64;
export const RESTIR_LIGHT_STRIDE_BYTES = 64;

function vector(value, length, label) {
  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== length ||
      Array.from(value).some(component => !Number.isFinite(component) || !Number.isFinite(Math.fround(component)))) {
    throw new TypeError(label + " must be a finite float32 vector with " + length + " components.");
  }
  return Array.from(value);
}

function finiteRange(value, label, minimum, maximum) {
  if (!Number.isFinite(value) || value < minimum || value > maximum ||
      !Number.isFinite(Math.fround(value))) {
    throw new RangeError(label + " must be a finite float32 in [" + minimum + ", " + maximum + "].");
  }
  return value;
}

export function packRestirSurfaces(surfaces) {
  if (!Array.isArray(surfaces) || surfaces.length < 1) {
    throw new TypeError("ReSTIR requires at least one surface record.");
  }
  const result = new Float32Array(surfaces.length * 16);
  surfaces.forEach((surface, index) => {
    if (!surface || typeof surface !== "object") throw new TypeError("ReSTIR surface " + index + " must be an object.");
    const position = vector(surface.position, 3, "Surface position");
    const normal = vector(surface.normal, 3, "Surface normal");
    const albedo = vector(surface.albedo, 3, "Surface albedo");
    const viewDirection = vector(surface.viewDirection, 3, "Surface view direction");
    const normalLength = Math.hypot(...normal);
    const viewLength = Math.hypot(...viewDirection);
    if (normalLength <= 1e-8 || viewLength <= 1e-8) {
      throw new RangeError("ReSTIR surface normal and view direction must be non-zero.");
    }
    const roughness = finiteRange(surface.roughness, "Surface roughness", 0.04, 1);
    const metalness = finiteRange(surface.metalness ?? 0, "Surface metalness", 0, 1);
    const valid = surface.valid !== false;
    const offset = index * 16;
    result.set([...position, valid ? 1 : 0], offset);
    result.set([...normal.map(value => value / normalLength), roughness], offset + 4);
    result.set([...albedo, metalness], offset + 8);
    result.set([...viewDirection.map(value => value / viewLength), 0], offset + 12);
  });
  return result;
}

export function packRestirLights(lights) {
  if (!Array.isArray(lights) || lights.length < 1) {
    throw new TypeError("ReSTIR requires at least one light record.");
  }
  const result = new Float32Array(lights.length * 16);
  const kindCodes = Object.freeze({ directional: 0, point: 1, spot: 2 });
  lights.forEach((light, index) => {
    if (!light || typeof light !== "object" || !Object.hasOwn(kindCodes, light.type)) {
      throw new TypeError("ReSTIR light " + index + " has an unsupported light type.");
    }
    const position = vector(light.position ?? [0, 0, 0], 3, "Light position");
    const direction = vector(light.direction ?? [0, -1, 0], 3, "Light direction");
    const radiance = vector(light.radiance, 3, "Light radiance");
    const intensity = finiteRange(light.intensity ?? 1, "Light intensity", 0, 1e12);
    const range = finiteRange(light.range ?? 1e6, "Light range", 0.001, 1e12);
    const directionLength = Math.hypot(...direction);
    if (light.type !== "point" && directionLength <= 1e-8) {
      throw new RangeError("Directional and spot light directions must be non-zero.");
    }
    const outerConeCos = finiteRange(light.outerConeCos ?? 0.7, "Light outer cone cosine", -1, 1);
    const innerConeCos = finiteRange(light.innerConeCos ?? 0.9, "Light inner cone cosine", -1, 1);
    if (light.type === "spot" && innerConeCos < outerConeCos) {
      throw new RangeError("Spot light inner cone cosine must be >= its outer cone cosine.");
    }
    const offset = index * 16;
    result.set([...position, kindCodes[light.type]], offset);
    result.set([
      ...direction.map(value => directionLength > 1e-8 ? value / directionLength : 0),
      range
    ], offset + 4);
    result.set([...radiance, intensity], offset + 8);
    result.set([outerConeCos, innerConeCos, 0, 0], offset + 12);
  });
  return result;
}

export const RESTIR_INVALID_PIXEL = 0xffffffff;

export function packRestirReprojectionMap(indices, pixelCount = indices?.length) {
  if (!Array.isArray(indices) && !ArrayBuffer.isView(indices)) {
    throw new TypeError("ReSTIR reprojection indices must be an array or typed array.");
  }
  if (!Number.isSafeInteger(pixelCount) || pixelCount < 1 || indices.length !== pixelCount) {
    throw new RangeError("ReSTIR reprojection map must contain exactly one entry per pixel.");
  }
  return new Uint32Array(Array.from(indices, (value, index) => {
    if (value === null || value === undefined || value === RESTIR_INVALID_PIXEL) return RESTIR_INVALID_PIXEL;
    if (!Number.isSafeInteger(value) || value < 0 || value >= pixelCount) {
      throw new RangeError("ReSTIR reprojection map entry " + index + " must address the previous frame.");
    }
    return value;
  }));
}

export function packRestirSpatialNeighbors(neighbors, pixelCount = neighbors?.length) {
  if (!Array.isArray(neighbors) || !Number.isSafeInteger(pixelCount) ||
      pixelCount < 1 || neighbors.length !== pixelCount) {
    throw new RangeError("ReSTIR spatial map must contain one neighbor set per pixel.");
  }
  const packed = new Uint32Array(pixelCount * 4);
  neighbors.forEach((set, pixel) => {
    if ((!Array.isArray(set) && !ArrayBuffer.isView(set)) || set.length !== 4) {
      throw new TypeError("ReSTIR spatial neighbor set " + pixel + " must contain exactly four entries.");
    }
    for (let index = 0; index < 4; index += 1) {
      const value = set[index];
      if (value !== RESTIR_INVALID_PIXEL &&
          (!Number.isSafeInteger(value) || value < 0 || value >= pixelCount)) {
        throw new RangeError("ReSTIR spatial neighbor index is outside the current frame.");
      }
      if (value === pixel) {
        throw new RangeError("ReSTIR spatial neighbor set cannot reference its own pixel.");
      }
      packed[pixel * 4 + index] = value;
    }
  });
  return packed;
}
