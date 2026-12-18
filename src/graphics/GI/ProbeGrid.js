export class ProbeGrid {
  constructor({ origin = [0, 0, 0], spacing = 2, dimensions = [8, 4, 8] } = {}) {
    if (!Array.isArray(origin) || origin.length !== 3 || !origin.every(Number.isFinite) || !Array.isArray(dimensions) || dimensions.length !== 3) throw new TypeError("ProbeGrid origin and dimensions must be finite vec3 values.");
    if (dimensions.some((value) => !Number.isInteger(value) || value < 1)) throw new RangeError("ProbeGrid dimensions must be positive integers.");
    if (!(spacing > 0) || !Number.isFinite(spacing)) throw new RangeError("ProbeGrid spacing must be finite and positive.");
    this.origin = Object.freeze([...origin]);
    this.spacing = spacing;
    this.dimensions = Object.freeze([...dimensions]);
    this.count = dimensions[0] * dimensions[1] * dimensions[2];
    if (!Number.isSafeInteger(this.count)) throw new RangeError("ProbeGrid dimensions exceed safe integer capacity.");
  }

  getPosition(x, y, z) {
    this.#assertCoordinate(x, y, z);
    return [
      this.origin[0] + x * this.spacing,
      this.origin[1] + y * this.spacing,
      this.origin[2] + z * this.spacing
    ];
  }

  getIndex(x, y, z) {
    this.#assertCoordinate(x, y, z);
    const [width, height] = this.dimensions;
    return x + width * (y + height * z);
  }

  getCoordinate(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) throw new RangeError("Probe index is outside the grid.");
    const [width, height] = this.dimensions;
    const z = Math.floor(index / (width * height));
    const remainder = index - z * width * height;
    const y = Math.floor(remainder / width);
    return [remainder - y * width, y, z];
  }

  #assertCoordinate(x, y, z) {
    const values = [x, y, z];
    if (values.some((value, axis) => !Number.isInteger(value) || value < 0 || value >= this.dimensions[axis])) {
      throw new RangeError("Probe coordinate is outside the grid.");
    }
  }
}