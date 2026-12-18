const SH_CONSTANTS = Object.freeze({
  l0: 0.28209479177387814,
  l1: 0.4886025119029199,
  l2a: 1.0925484305920792,
  l2b: 0.31539156525252005,
  l2c: 0.5462742152960396
});

function normalizeDirection(direction) {
  if (!direction || direction.length !== 3 || direction.some((value) => !Number.isFinite(value))) {
    throw new TypeError("Spherical harmonics direction must be a finite vec3.");
  }
  const length = Math.hypot(direction[0], direction[1], direction[2]);
  if (length <= 1e-12) throw new RangeError("Spherical harmonics direction cannot be zero.");
  return direction.map((value) => value / length);
}

export function evaluateSH9Basis(direction) {
  const [x, y, z] = normalizeDirection(direction);
  const c = SH_CONSTANTS;
  return new Float64Array([
    c.l0,
    c.l1 * y,
    c.l1 * z,
    c.l1 * x,
    c.l2a * x * y,
    c.l2a * y * z,
    c.l2b * (3 * z * z - 1),
    c.l2a * x * z,
    c.l2c * (x * x - y * y)
  ]);
}

export class SphericalHarmonics9 {
  constructor() {
    this.coefficients = new Float64Array(27);
    this.totalWeight = 0;
  }

  addSample(direction, radiance, solidAngleWeight = 1) {
    if (!radiance || radiance.length !== 3 || radiance.some((value) => !Number.isFinite(value) || value < 0)) {
      throw new TypeError("SH radiance must be a finite non-negative RGB triplet.");
    }
    if (!(solidAngleWeight > 0) || !Number.isFinite(solidAngleWeight)) {
      throw new RangeError("SH sample weight must be finite and positive.");
    }
    const basis = evaluateSH9Basis(direction);
    for (let coefficient = 0; coefficient < 9; coefficient += 1) {
      const factor = basis[coefficient] * solidAngleWeight;
      for (let channel = 0; channel < 3; channel += 1) {
        this.coefficients[coefficient * 3 + channel] += radiance[channel] * factor;
      }
    }
    this.totalWeight += solidAngleWeight;
    return this;
  }

  evaluateRadiance(direction) {
    const basis = evaluateSH9Basis(direction);
    const result = [0, 0, 0];
    for (let coefficient = 0; coefficient < 9; coefficient += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        result[channel] += this.coefficients[coefficient * 3 + channel] * basis[coefficient];
      }
    }
    return result.map((value) => Math.max(0, value));
  }

  evaluateIrradiance(direction) {
    const basis = evaluateSH9Basis(direction);
    const convolution = [Math.PI, 2 * Math.PI / 3, Math.PI / 4];
    const result = [0, 0, 0];
    for (let coefficient = 0; coefficient < 9; coefficient += 1) {
      const band = coefficient === 0 ? 0 : coefficient <= 3 ? 1 : 2;
      const factor = basis[coefficient] * convolution[band];
      for (let channel = 0; channel < 3; channel += 1) {
        result[channel] += this.coefficients[coefficient * 3 + channel] * factor;
      }
    }
    return result.map((value) => Math.max(0, value));
  }

  normalize(totalWeight = this.totalWeight) {
    if (!(totalWeight > 0) || !Number.isFinite(totalWeight)) throw new RangeError("Cannot normalize an empty SH accumulator.");
    for (let index = 0; index < this.coefficients.length; index += 1) {
      this.coefficients[index] /= totalWeight;
    }
    this.totalWeight = 1;
    return this;
  }

  reset() {
    this.coefficients.fill(0);
    this.totalWeight = 0;
  }

  toFloat32Array() {
    return Float32Array.from(this.coefficients);
  }
}