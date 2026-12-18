function halton(index, base) {
  let fraction = 1;
  let result = 0;
  while (index > 0) {
    fraction /= base;
    result += fraction * (index % base);
    index = Math.floor(index / base);
  }
  return result;
}

export class TemporalHistory {
  constructor({ sequenceLength = 8 } = {}) {
    if (!Number.isInteger(sequenceLength) || sequenceLength < 2) throw new RangeError("Temporal sequence length must be at least 2.");
    this.sequenceLength = sequenceLength;
    this.frameIndex = 0;
    this.width = 0;
    this.height = 0;
    this.cameraKey = null;
    this.valid = false;
    this.generation = 0;
  }

  beginFrame(width, height, cameraKey = null) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new RangeError("Temporal history requires positive integer dimensions.");
    }
    if (this.width !== width || this.height !== height || this.cameraKey !== cameraKey) {
      this.invalidate();
      this.width = width;
      this.height = height;
      this.cameraKey = cameraKey;
    }
    const sample = (this.frameIndex % this.sequenceLength) + 1;
    const jitter = Object.freeze([
      (halton(sample, 2) - 0.5) / width,
      (halton(sample, 3) - 0.5) / height
    ]);
    this.frameIndex += 1;
    return Object.freeze({ jitter, historyValid: this.valid, generation: this.generation, sample });
  }

  commit() {
    this.valid = true;
  }

  invalidate() {
    this.valid = false;
    this.frameIndex = 0;
    this.generation += 1;
  }
}