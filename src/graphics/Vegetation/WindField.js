export class WindField {
  constructor({ direction = [1, 0], speed = 1.2, strength = 0.18, spatialFrequency = 0.075 } = {}) {
    if (direction.length !== 2 || direction.some((value) => !Number.isFinite(value))) {
      throw new TypeError("Wind direction must be a finite [x,z] pair.");
    }
    if (![speed, strength, spatialFrequency].every(Number.isFinite) || !(speed >= 0) || !(strength >= 0) || !(spatialFrequency > 0)) throw new RangeError("Invalid wind field parameters.");
    const length = Math.hypot(direction[0], direction[1]);
    if (length <= 1e-12) throw new RangeError("Wind direction cannot be zero.");
    this.direction = Object.freeze([direction[0] / length, direction[1] / length]);
    this.speed = speed;
    this.strength = strength;
    this.spatialFrequency = spatialFrequency;
  }

  sample(x, z, time) {
    const phase = (x * this.direction[0] + z * this.direction[1]) * this.spatialFrequency - time * this.speed;
    const gust = Math.sin(phase) * 0.65 + Math.sin(phase * 0.43 + 1.7) * 0.35;
    return gust * this.strength;
  }

  toUniformArray(time) {
    return new Float32Array([
      time, this.strength, this.speed, this.spatialFrequency,
      this.direction[0], this.direction[1], 0, 0
    ]);
  }
}