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