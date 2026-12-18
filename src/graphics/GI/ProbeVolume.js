import { evaluateSH9Basis } from "./SphericalHarmonics9.js";
import { evaluateProbeVisibility, probeToPointVector } from "./ProbeVisibility.js";

const IRRADIANCE_CONVOLUTION = Object.freeze([Math.PI, 2 * Math.PI / 3, Math.PI / 4]);

export function evaluateSH9Irradiance(coefficients, normal) {
  if (!(coefficients instanceof Float32Array || coefficients instanceof Float64Array) || coefficients.length !== 27) {
    throw new TypeError("SH9 coefficients must contain 27 RGB values.");
  }
  const basis = evaluateSH9Basis(normal);
  const result = [0, 0, 0];
  for (let coefficient = 0; coefficient < 9; coefficient += 1) {
    const band = coefficient === 0 ? 0 : coefficient <= 3 ? 1 : 2;
    const weight = basis[coefficient] * IRRADIANCE_CONVOLUTION[band];
    for (let channel = 0; channel < 3; channel += 1) {
      result[channel] += coefficients[coefficient * 3 + channel] * weight;
    }
  }
  return result.map((value) => Math.max(0, value));
}

export class ProbeVolume {
  constructor(grid, { coefficients = null, validity = null, visibilityMoments = null, relocations = null } = {}) {
    if (!grid || !Number.isInteger(grid.count) || grid.count < 1 || typeof grid.getIndex !== "function") {
      throw new TypeError("ProbeVolume requires a compatible ProbeGrid.");
    }
    const coefficientCount = grid.count * 27;
    if (coefficients !== null && (!(coefficients instanceof Float32Array) || coefficients.length !== coefficientCount)) {
      throw new TypeError("Probe volume coefficients must be a Float32Array with 27 values per probe.");
    }
    if (validity !== null && (!(validity instanceof Float32Array) || validity.length !== grid.count)) {
      throw new TypeError("Probe validity must contain one float32 value per probe.");
    }
    if (visibilityMoments !== null &&
        (!(visibilityMoments instanceof Float32Array) || visibilityMoments.length !== grid.count * 18)) {
      throw new TypeError("Directional visibility moments must contain 18 float32 values per probe.");
    }
    if (relocations !== null &&
        (!(relocations instanceof Float32Array) || relocations.length !== grid.count * 3)) {
      throw new TypeError("Probe relocations must contain one float32 vec3 per probe.");
    }
    this.grid = grid;
    this.coefficients = coefficients ? new Float32Array(coefficients) : new Float32Array(coefficientCount);
    this.validity = validity ? new Float32Array(validity) : new Float32Array(grid.count).fill(1);
    this.visibilityMoments = visibilityMoments ? new Float32Array(visibilityMoments) : null;
    this.relocations = relocations ? new Float32Array(relocations) : new Float32Array(grid.count * 3);
    this.validity.forEach((value) => {
      if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError("Probe validity weights must be finite and in [0, 1].");
    });
    if (!this.relocations.every(Number.isFinite) ||
        (this.visibilityMoments && !this.visibilityMoments.every(Number.isFinite))) {
      throw new TypeError("Probe relocation and visibility moment values must be finite.");
    }
  }

  setProbe(x, y, z, coefficients, validity = 1) {
    if (!(coefficients instanceof Float32Array || coefficients instanceof Float64Array) || coefficients.length !== 27) {
      throw new TypeError("Each probe requires 27 SH9 coefficients.");
    }
    if (!coefficients.every(Number.isFinite)) throw new TypeError("Probe coefficients must be finite.");
    if (!Number.isFinite(validity) || validity < 0 || validity > 1) throw new RangeError("Probe validity must be in [0, 1].");
    const index = this.grid.getIndex(x, y, z);
    this.coefficients.set(coefficients, index * 27);
    this.validity[index] = validity;
    return index;
  }

  sampleCoefficients(position, {
    visibilitySampler = null,
    visibilityBias = 0.02,
    minimumVariance = 1e-4,
    lightLeakReduction = 0.2
  } = {}) {
    if ((!Array.isArray(position) && !ArrayBuffer.isView(position)) ||
        position.length !== 3 || [...position].some((value) => !Number.isFinite(value))) {
      throw new TypeError("Probe sampling position must be a finite vec3.");
    }
    if (visibilitySampler !== null && typeof visibilitySampler !== "function") {
      throw new TypeError("Probe visibility sampler must be a function.");
    }
    const coordinate = [...position].map((value, axis) => {
      const gridCoordinate = (value - this.grid.origin[axis]) / this.grid.spacing;
      return Math.max(0, Math.min(this.grid.dimensions[axis] - 1, gridCoordinate));
    });
    const lower = coordinate.map((value) => Math.floor(value));
    const upper = lower.map((value, axis) => Math.min(this.grid.dimensions[axis] - 1, value + 1));
    const fraction = coordinate.map((value, axis) => value - lower[axis]);
    const blended = new Float32Array(27);
    let totalWeight = 0;

    for (let zCorner = 0; zCorner < 2; zCorner += 1) {
      for (let yCorner = 0; yCorner < 2; yCorner += 1) {
        for (let xCorner = 0; xCorner < 2; xCorner += 1) {
          const x = xCorner ? upper[0] : lower[0];
          const y = yCorner ? upper[1] : lower[1];
          const z = zCorner ? upper[2] : lower[2];
          const trilinear = (xCorner ? fraction[0] : 1 - fraction[0]) *
            (yCorner ? fraction[1] : 1 - fraction[1]) *
            (zCorner ? fraction[2] : 1 - fraction[2]);
          const index = this.grid.getIndex(x, y, z);
          let visibility = 1;
          if (visibilitySampler || this.visibilityMoments) {
            const probePosition = this.grid.getPosition(x, y, z);
            probePosition[0] += this.relocations[index * 3];
            probePosition[1] += this.relocations[index * 3 + 1];
            probePosition[2] += this.relocations[index * 3 + 2];
            const ray = probeToPointVector(probePosition, position);
            if (ray.distance > 1e-8) {
              let moments = visibilitySampler?.(index, ray.direction) ?? null;
              if (!visibilitySampler && this.visibilityMoments) {
                const offset = index * 18;
                const basis = evaluateSH9Basis(ray.direction);
                let meanDistance = 0;
                let meanSquaredDistance = 0;
                for (let coefficient = 0; coefficient < 9; coefficient += 1) {
                  meanDistance += this.visibilityMoments[offset + coefficient * 2] * basis[coefficient];
                  meanSquaredDistance += this.visibilityMoments[offset + coefficient * 2 + 1] * basis[coefficient];
                }
                meanDistance = Math.max(0, meanDistance);
                meanSquaredDistance = Math.max(meanDistance * meanDistance, meanSquaredDistance);
                moments = { meanDistance, meanSquaredDistance };
              }
              if (!moments) continue;
              visibility = evaluateProbeVisibility({
                distance: ray.distance,
                meanDistance: moments.meanDistance,
                meanSquaredDistance: moments.meanSquaredDistance,
                bias: visibilityBias,
                minimumVariance,
                lightLeakReduction
              });
            }
          }
          const weight = trilinear * this.validity[index] * visibility;
          if (weight <= 0) continue;
          totalWeight += weight;
          const offset = index * 27;
          for (let coefficient = 0; coefficient < 27; coefficient += 1) {
            blended[coefficient] += this.coefficients[offset + coefficient] * weight;
          }
        }
      }
    }
    if (totalWeight <= 1e-8) return null;
    for (let index = 0; index < blended.length; index += 1) blended[index] /= totalWeight;
    return blended;
  }

  sampleIrradiance(position, normal, options = {}) {
    const coefficients = this.sampleCoefficients(position, options);
    return coefficients ? evaluateSH9Irradiance(coefficients, normal) : [0, 0, 0];
  }

  toFloat32Array() {
    return new Float32Array(this.coefficients);
  }
}
