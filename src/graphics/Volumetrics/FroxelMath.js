const FOUR_PI = 4 * Math.PI;

export class FroxelGrid {
  constructor({
    width,
    height,
    tileSize = 8,
    depthSlices = 64,
    near = 0.1,
    far = 1000
  } = {}) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new RangeError("Froxel viewport dimensions must be positive safe integers.");
    }
    if (!Number.isSafeInteger(tileSize) || tileSize < 1) {
      throw new RangeError("Froxel tile size must be a positive safe integer.");
    }
    if (!Number.isSafeInteger(depthSlices) || depthSlices < 1) {
      throw new RangeError("Froxel depth slice count must be a positive safe integer.");
    }
    if (!Number.isFinite(near) || !Number.isFinite(far) || near <= 0 || far <= near) {
      throw new RangeError("Froxel depth range requires finite 0 < near < far.");
    }
    this.width = width;
    this.height = height;
    this.tileSize = tileSize;
    this.depthSlices = depthSlices;
    this.near = near;
    this.far = far;
    this.columns = Math.ceil(width / tileSize);
    this.rows = Math.ceil(height / tileSize);
    this.count = this.columns * this.rows * depthSlices;
    if (!Number.isSafeInteger(this.count)) throw new RangeError("Froxel grid exceeds safe integer capacity.");
    this.logDepthRange = Math.log(far / near);
    Object.freeze(this);
  }

  getDepthSlice(viewDepth) {
    if (!Number.isFinite(viewDepth) || viewDepth < 0) {
      throw new RangeError("Froxel view depth must be finite and non-negative.");
    }
    const depth = Math.max(this.near, Math.min(this.far, viewDepth));
    if (depth >= this.far) return this.depthSlices - 1;
    return Math.min(
      this.depthSlices - 1,
      Math.floor(Math.log(depth / this.near) / this.logDepthRange * this.depthSlices)
    );
  }

  getDepthBounds(slice) {
    if (!Number.isSafeInteger(slice) || slice < 0 || slice >= this.depthSlices) {
      throw new RangeError("Froxel depth slice is outside the grid.");
    }
    const near = this.near * Math.exp(this.logDepthRange * slice / this.depthSlices);
    const far = this.near * Math.exp(this.logDepthRange * (slice + 1) / this.depthSlices);
    return Object.freeze([near, far]);
  }

  getClusterIndex(pixelX, pixelY, viewDepth) {
    if (!Number.isFinite(pixelX) || !Number.isFinite(pixelY) ||
        pixelX < 0 || pixelX >= this.width || pixelY < 0 || pixelY >= this.height) {
      throw new RangeError("Froxel pixel lies outside the viewport.");
    }
    const x = Math.floor(pixelX / this.tileSize);
    const y = Math.floor(pixelY / this.tileSize);
    const z = this.getDepthSlice(viewDepth);
    return x + this.columns * (y + this.rows * z);
  }

  getCoordinate(index) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.count) {
      throw new RangeError("Froxel index is outside the grid.");
    }
    const planeSize = this.columns * this.rows;
    const z = Math.floor(index / planeSize);
    const remainder = index - z * planeSize;
    const y = Math.floor(remainder / this.columns);
    return Object.freeze([remainder - y * this.columns, y, z]);
  }
}

export function evaluateHenyeyGreenstein(cosTheta, anisotropy = 0) {
  if (!Number.isFinite(cosTheta) || cosTheta < -1 || cosTheta > 1) {
    throw new RangeError("Phase cosine must be finite and in [-1, 1].");
  }
  if (!Number.isFinite(anisotropy) || anisotropy <= -0.99 || anisotropy >= 0.99) {
    throw new RangeError("Henyey-Greenstein anisotropy must be in (-0.99, 0.99).");
  }
  const g2 = anisotropy * anisotropy;
  const denominator = Math.pow(1 + g2 - 2 * anisotropy * cosTheta, 1.5);
  return (1 - g2) / (FOUR_PI * denominator);
}

export function beerLambertTransmittance(extinctionCoefficient, distance) {
  if (!Number.isFinite(extinctionCoefficient) || extinctionCoefficient < 0) {
    throw new RangeError("Extinction coefficient must be finite and non-negative.");
  }
  if (!Number.isFinite(distance) || distance < 0) {
    throw new RangeError("Medium distance must be finite and non-negative.");
  }
  return Math.exp(-extinctionCoefficient * distance);
}

/**
 * Exact integration for a homogeneous segment with constant source radiance
 * density and scalar extinction. sourceRadiance is the in-scattering source
 * term per world-space metre, in scene-linear units.
 */
export function integrateHomogeneousMediumSegment(sourceRadiance, extinctionCoefficient, distance) {
  if (!Array.isArray(sourceRadiance) || sourceRadiance.length !== 3 ||
      sourceRadiance.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new TypeError("Medium source radiance must be a finite non-negative RGB triplet.");
  }
  if (!Number.isFinite(extinctionCoefficient) || extinctionCoefficient < 0) {
    throw new RangeError("Extinction coefficient must be finite and non-negative.");
  }
  if (!Number.isFinite(distance) || distance < 0) {
    throw new RangeError("Medium distance must be finite and non-negative.");
  }
  const transmittance = beerLambertTransmittance(extinctionCoefficient, distance);
  const integralScale = extinctionCoefficient > 1e-8
    ? (1 - transmittance) / extinctionCoefficient
    : distance;
  return Object.freeze({
    inScattering: Object.freeze(sourceRadiance.map((value) => value * integralScale)),
    transmittance
  });
}

export function compositeMediumSegment(accumulatedRadiance, accumulatedTransmittance, segment) {
  if (!Array.isArray(accumulatedRadiance) || accumulatedRadiance.length !== 3 ||
      accumulatedRadiance.some((value) => !Number.isFinite(value))) {
    throw new TypeError("Accumulated radiance must be a finite RGB triplet.");
  }
  if (!Number.isFinite(accumulatedTransmittance) || accumulatedTransmittance < 0 || accumulatedTransmittance > 1) {
    throw new RangeError("Accumulated transmittance must be in [0, 1].");
  }
  if (!segment || !Array.isArray(segment.inScattering) || segment.inScattering.length !== 3 ||
      segment.inScattering.some((value) => !Number.isFinite(value)) ||
      !Number.isFinite(segment.transmittance) || segment.transmittance < 0 || segment.transmittance > 1) {
    throw new TypeError("Medium segment is invalid.");
  }
  return Object.freeze({
    radiance: Object.freeze(accumulatedRadiance.map(
      (value, channel) => value + accumulatedTransmittance * segment.inScattering[channel]
    )),
    transmittance: accumulatedTransmittance * segment.transmittance
  });
}


/**
 * Packs scene-linear in-scattering source terms and scalar extinction
 * coefficients into one vec4<f32> record per froxel. Source RGB is radiance
 * generated per world-space metre by a separate light-injection stage.
 */
export function packFroxelSourceRecords(records, expectedCount = records?.length) {
  if (!Array.isArray(records)) throw new TypeError("Froxel source records must be an array.");
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 0 || records.length !== expectedCount) {
    throw new RangeError("Froxel source record count does not match the target volume.");
  }
  const packed = new Float32Array(records.length * 4);
  records.forEach((record, index) => {
    if (!record || !Array.isArray(record.sourceRadiance) || record.sourceRadiance.length !== 3 ||
        record.sourceRadiance.some((value) => !Number.isFinite(value) || value < 0)) {
      throw new TypeError("Froxel source radiance must be a finite non-negative RGB triplet.");
    }
    if (!Number.isFinite(record.extinctionCoefficient) || record.extinctionCoefficient < 0) {
      throw new RangeError("Froxel extinction coefficient must be finite and non-negative.");
    }
    const offset = index * 4;
    packed[offset] = record.sourceRadiance[0];
    packed[offset + 1] = record.sourceRadiance[1];
    packed[offset + 2] = record.sourceRadiance[2];
    packed[offset + 3] = record.extinctionCoefficient;
  });
  return packed;
}


export function packFroxelMediumRecords(records, expectedCount = records?.length) {
  if (!Array.isArray(records) || !Number.isSafeInteger(expectedCount) ||
      expectedCount < 1 || records.length !== expectedCount) {
    throw new RangeError("Froxel medium record count must match the positive cell count.");
  }
  const packed = new Float32Array(records.length * 8);
  records.forEach((record, index) => {
    if (!record || !Array.isArray(record.worldPosition) || record.worldPosition.length !== 3 ||
        record.worldPosition.some((value) => !Number.isFinite(value)) ||
        !Array.isArray(record.scatteringCoefficient) || record.scatteringCoefficient.length !== 3 ||
        record.scatteringCoefficient.some((value) => !Number.isFinite(value) || value < 0)) {
      throw new TypeError("Froxel medium records require finite position and non-negative RGB scattering.");
    }
    if (!Number.isFinite(record.extinctionCoefficient) || record.extinctionCoefficient < 0) {
      throw new RangeError("Froxel extinction coefficient must be finite and non-negative.");
    }
    const anisotropy = record.anisotropy ?? 0;
    if (!Number.isFinite(anisotropy) || anisotropy <= -0.95 || anisotropy >= 0.95) {
      throw new RangeError("Froxel anisotropy must be in (-0.95, 0.95).");
    }
    const offset = index * 8;
    packed.set(record.worldPosition, offset);
    packed[offset + 3] = record.extinctionCoefficient;
    packed.set(record.scatteringCoefficient, offset + 4);
    packed[offset + 7] = anisotropy;
  });
  return packed;
}

export function packFroxelLightRecords(lights) {
  if (!Array.isArray(lights)) throw new TypeError("Froxel lights must be an array.");
  const packed = new Float32Array(Math.max(1, lights.length) * 16);
  const typeCodes = { directional: 0, point: 1, spot: 2 };
  lights.forEach((light, index) => {
    if (!light || !Object.hasOwn(typeCodes, light.type)) {
      throw new RangeError("Froxel light type must be directional, point or spot.");
    }
    const position = light.position ?? [0, 0, 0];
    if (light.type !== "directional" && !Array.isArray(light.position)) {
      throw new TypeError("Froxel point and spot lights require a position.");
    }
    const direction = light.direction ?? (light.type === "point" ? [0, -1, 0] : null);
    const radiance = light.radiance;
    for (const [value, label, nonNegative] of [
      [position, "position", false],
      [direction, "direction", false],
      [radiance, "radiance", true]
    ]) {
      if (!Array.isArray(value) || value.length !== 3 ||
          value.some((component) => !Number.isFinite(component) || (nonNegative && component < 0))) {
        throw new TypeError("Froxel light " + label + " must be a finite vec3.");
      }
    }
    if (Math.hypot(...direction) <= 1e-8) throw new RangeError("Froxel light direction cannot be zero.");
    const range = light.range ?? 100;
    const minimumDistance = light.minimumDistance ?? 0.05;
    const innerCos = light.innerConeCos ?? 0.9;
    const outerCos = light.outerConeCos ?? 0.8;
    if (!Number.isFinite(range) || range <= 0 ||
        !Number.isFinite(minimumDistance) || minimumDistance <= 0) {
      throw new RangeError("Froxel local-light range and minimumDistance must be positive.");
    }
    if (![innerCos, outerCos].every(Number.isFinite) ||
        innerCos < -1 || innerCos > 1 || outerCos < -1 || outerCos > 1 || outerCos > innerCos) {
      throw new RangeError("Froxel spotlight cosine limits require -1 <= outer <= inner <= 1.");
    }
    const length = Math.hypot(...direction);
    const offset = index * 16;
    packed.set(position, offset);
    packed[offset + 3] = typeCodes[light.type];
    packed.set(direction.map((value) => value / length), offset + 4);
    packed[offset + 7] = range;
    packed.set(radiance, offset + 8);
    packed[offset + 11] = innerCos;
    packed[offset + 12] = outerCos;
    packed[offset + 13] = minimumDistance;
  });
  return packed;
}
