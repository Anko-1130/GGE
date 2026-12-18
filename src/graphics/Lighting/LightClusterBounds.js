export function packLightClusterBounds(records, dimensions) {
  if (!Array.isArray(dimensions) || dimensions.length !== 3 ||
      dimensions.some((value) => !Number.isSafeInteger(value) || value < 1)) {
    throw new TypeError("Cluster dimensions must be three positive safe integers.");
  }
  if (!Array.isArray(records)) throw new TypeError("Light bounds must be an array.");
  const packed = new Uint32Array(records.length * 8);
  records.forEach((record, index) => {
    if (!record || !Array.isArray(record.min) || !Array.isArray(record.max) ||
        record.min.length !== 3 || record.max.length !== 3) {
      throw new TypeError(`Light bounds record ${index} must contain min/max vec3 values.`);
    }
    for (let axis = 0; axis < 3; axis += 1) {
      const minimum = record.min[axis];
      const maximum = record.max[axis];
      if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(maximum) ||
          minimum < 0 || maximum < minimum || maximum >= dimensions[axis]) {
        throw new RangeError(`Light bounds record ${index} is outside the cluster grid.`);
      }
      packed[index * 8 + axis] = minimum;
      packed[index * 8 + 4 + axis] = maximum;
    }
  });
  return packed;
}

export function projectViewSpaceSphereToClusters(position, radius, camera, grid) {
  if (!Array.isArray(position) || position.length !== 3 || position.some((value) => !Number.isFinite(value))) {
    throw new TypeError("Light view-space position must be a finite vec3.");
  }
  if (!Number.isFinite(radius) || radius < 0) throw new RangeError("Light sphere radius must be finite and non-negative.");
  if (!camera?.isPerspectiveCamera || !camera.projectionMatrix?.elements) {
    throw new TypeError("Cluster projection currently requires a Three.js PerspectiveCamera.");
  }
  if (!grid || !Number.isInteger(grid.columns) || !Number.isInteger(grid.rows) ||
      !Number.isInteger(grid.depthSlices) || !Number.isInteger(grid.width) || !Number.isInteger(grid.height) ||
      typeof grid.getDepthSlice !== "function") {
    throw new TypeError("Light cluster projection requires a compatible ClusteredLightGrid.");
  }

  const depth = -position[2];
  if (depth + radius <= grid.near || depth - radius >= grid.far) return null;

  let minPixelX = 0;
  let maxPixelX = grid.width;
  let minPixelY = 0;
  let maxPixelY = grid.height;

  if (depth - radius > grid.near) {
    const matrix = camera.projectionMatrix.elements;
    let minNdcX = Infinity;
    let maxNdcX = -Infinity;
    let minNdcY = Infinity;
    let maxNdcY = -Infinity;

    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const x = position[0] + sx * radius;
          const y = position[1] + sy * radius;
          const z = position[2] + sz * radius;
          const clipX = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
          const clipY = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
          const clipW = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
          if (!(clipW > 0)) {
            minNdcX = -Infinity;
            maxNdcX = Infinity;
            minNdcY = -Infinity;
            maxNdcY = Infinity;
            break;
          }
          const ndcX = clipX / clipW;
          const ndcY = clipY / clipW;
          minNdcX = Math.min(minNdcX, ndcX);
          maxNdcX = Math.max(maxNdcX, ndcX);
          minNdcY = Math.min(minNdcY, ndcY);
          maxNdcY = Math.max(maxNdcY, ndcY);
        }
        if (!Number.isFinite(minNdcX) || !Number.isFinite(maxNdcX)) break;
      }
      if (!Number.isFinite(minNdcX) || !Number.isFinite(maxNdcX)) break;
    }

    if (minNdcX > 1 || maxNdcX < -1 || minNdcY > 1 || maxNdcY < -1) return null;
    minPixelX = Math.max(0, Math.min(grid.width, (minNdcX * 0.5 + 0.5) * grid.width));
    maxPixelX = Math.max(0, Math.min(grid.width, (maxNdcX * 0.5 + 0.5) * grid.width));
    minPixelY = Math.max(0, Math.min(grid.height, (1 - (maxNdcY * 0.5 + 0.5)) * grid.height));
    maxPixelY = Math.max(0, Math.min(grid.height, (1 - (minNdcY * 0.5 + 0.5)) * grid.height));
    if (minPixelX > maxPixelX || minPixelY > maxPixelY) return null;
  }

  const minimum = [
    Math.min(grid.columns - 1, Math.floor(minPixelX / grid.tileSize)),
    Math.min(grid.rows - 1, Math.floor(minPixelY / grid.tileSize)),
    grid.getDepthSlice(Math.max(grid.near, depth - radius))
  ];
  const maximum = [
    Math.min(grid.columns - 1, Math.floor(maxPixelX / grid.tileSize)),
    Math.min(grid.rows - 1, Math.floor(maxPixelY / grid.tileSize)),
    grid.getDepthSlice(Math.min(grid.far, depth + radius))
  ];
  return { min: minimum, max: maximum };
}

export function buildLightClusterBounds(viewSpaceLights, camera, grid) {
  if (!Array.isArray(viewSpaceLights)) throw new TypeError("View-space lights must be an array.");
  const records = [];
  const sourceIndices = [];
  viewSpaceLights.forEach((light, index) => {
    if (!light || !Array.isArray(light.position) || !Number.isFinite(light.radius)) {
      throw new TypeError(`View-space light ${index} requires position and radius.`);
    }
    const bounds = projectViewSpaceSphereToClusters(light.position, light.radius, camera, grid);
    if (bounds) {
      records.push(bounds);
      sourceIndices.push(index);
    }
  });
  return Object.freeze({
    bounds: packLightClusterBounds(records, [grid.columns, grid.rows, grid.depthSlices]),
    sourceIndices: Uint32Array.from(sourceIndices),
    count: records.length
  });
}