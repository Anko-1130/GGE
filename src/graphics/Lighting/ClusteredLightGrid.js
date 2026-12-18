export class ClusteredLightGrid {
  constructor({
    width,
    height,
    tileSize = 16,
    depthSlices = 24,
    near = 0.1,
    far = 1000
  } = {}) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new RangeError("Clustered light viewport dimensions must be positive integers.");
    }
    if (!Number.isInteger(tileSize) || tileSize < 4) throw new RangeError("Cluster tile size must be an integer of at least 4.");
    if (!Number.isInteger(depthSlices) || depthSlices < 1) throw new RangeError("Cluster depth slices must be a positive integer.");
    if (!(near > 0) || !(far > near) || !Number.isFinite(near) || !Number.isFinite(far)) {
      throw new RangeError("Cluster depth range requires finite 0 < near < far.");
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
    this.logDepthRange = Math.log(far / near);
  }

  getDepthSlice(viewDepth) {
    if (!Number.isFinite(viewDepth) || viewDepth < 0) throw new RangeError("View depth must be finite and non-negative.");
    const depth = Math.max(this.near, Math.min(this.far, viewDepth));
    if (depth >= this.far) return this.depthSlices - 1;
    return Math.min(this.depthSlices - 1, Math.floor(Math.log(depth / this.near) / this.logDepthRange * this.depthSlices));
  }

  getClusterIndex(pixelX, pixelY, viewDepth) {
    if (!Number.isFinite(pixelX) || !Number.isFinite(pixelY) ||
        pixelX < 0 || pixelX >= this.width || pixelY < 0 || pixelY >= this.height) {
      throw new RangeError("Screen pixel lies outside the clustered-light viewport.");
    }
    const x = Math.floor(pixelX / this.tileSize);
    const y = Math.floor(pixelY / this.tileSize);
    const z = this.getDepthSlice(viewDepth);
    return x + this.columns * (y + this.rows * z);
  }

  getClusterCoordinate(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.count) throw new RangeError("Cluster index is outside the grid.");
    const planeSize = this.columns * this.rows;
    const z = Math.floor(index / planeSize);
    const remainder = index - z * planeSize;
    const y = Math.floor(remainder / this.columns);
    return [remainder - y * this.columns, y, z];
  }

  getDepthBounds(slice) {
    if (!Number.isInteger(slice) || slice < 0 || slice >= this.depthSlices) throw new RangeError("Depth slice is outside the grid.");
    const start = this.near * Math.exp(this.logDepthRange * slice / this.depthSlices);
    const end = this.near * Math.exp(this.logDepthRange * (slice + 1) / this.depthSlices);
    return [start, end];
  }

  getScreenBounds(tileX, tileY) {
    if (!Number.isInteger(tileX) || !Number.isInteger(tileY) ||
        tileX < 0 || tileX >= this.columns || tileY < 0 || tileY >= this.rows) {
      throw new RangeError("Screen tile is outside the clustered-light grid.");
    }
    const minX = tileX * this.tileSize;
    const minY = tileY * this.tileSize;
    return [minX, minY, Math.min(this.width, minX + this.tileSize), Math.min(this.height, minY + this.tileSize)];
  }
}