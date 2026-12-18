export class ProbeAtlasLayout {
  constructor(probeCount, { resolution = 8, border = 2, maxTextureDimension = 16384 } = {}) {
    if (!Number.isInteger(probeCount) || probeCount < 1) throw new RangeError("Probe atlas requires at least one probe.");
    if (!Number.isInteger(resolution) || resolution < 4) throw new RangeError("Probe resolution must be an integer of at least 4.");
    if (!Number.isInteger(border) || border < 0) throw new RangeError("Probe border must be a non-negative integer.");
    if (!Number.isInteger(maxTextureDimension) || maxTextureDimension < resolution + border * 2) {
      throw new RangeError("Maximum texture dimension is too small for one probe tile.");
    }

    this.probeCount = probeCount;
    this.resolution = resolution;
    this.border = border;
    this.tileSize = resolution + border * 2;
    const maxColumns = Math.floor(maxTextureDimension / this.tileSize);
    this.columns = Math.min(Math.ceil(Math.sqrt(probeCount)), maxColumns);
    this.rows = Math.ceil(probeCount / this.columns);
    this.width = this.columns * this.tileSize;
    this.height = this.rows * this.tileSize;
    if (this.height > maxTextureDimension) throw new RangeError("Probe atlas exceeds the maximum texture dimension.");
    Object.freeze(this);
  }

  getRect(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.probeCount) throw new RangeError("Probe index is outside the atlas.");
    const column = index % this.columns;
    const row = Math.floor(index / this.columns);
    const x = column * this.tileSize;
    const y = row * this.tileSize;
    return Object.freeze({
      x, y, width: this.tileSize, height: this.tileSize,
      innerX: x + this.border, innerY: y + this.border,
      innerWidth: this.resolution, innerHeight: this.resolution
    });
  }
}