export function selectHiZMipForBounds(minX, minY, maxX, maxY, mipCount) {
  const values = [minX, minY, maxX, maxY];
  if (values.some((value) => !Number.isInteger(value) || value < 0) ||
      maxX < minX || maxY < minY) {
    throw new RangeError("Hi-Z bounds must be ordered non-negative integer pixels.");
  }
  if (!Number.isInteger(mipCount) || mipCount < 1) throw new RangeError("Hi-Z mipCount must be positive.");
  const span = Math.max(maxX - minX + 1, maxY - minY + 1);
  let mip = 0;
  while (mip + 1 < mipCount && Math.floor(span / 2 ** mip) > 8) mip += 1;
  return mip;
}

export function packOcclusionCandidates(candidates, { width, height } = {}) {
  if (!Array.isArray(candidates)) throw new TypeError("Occlusion candidates must be an array.");
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError("Occlusion viewport dimensions must be positive integers.");
  }
  const buffer = new ArrayBuffer(candidates.length * 32);
  const words = new Uint32Array(buffer);
  const floats = new Float32Array(buffer);
  candidates.forEach((candidate, index) => {
    const bounds = [candidate?.minX, candidate?.minY, candidate?.maxX, candidate?.maxY];
    if (bounds.some((value) => !Number.isInteger(value) || value < 0) ||
        bounds[2] < bounds[0] || bounds[3] < bounds[1] ||
        bounds[2] >= width || bounds[3] >= height) {
      throw new RangeError(`Occlusion candidate ${index} has invalid or unclamped pixel bounds.`);
    }
    if (!Number.isFinite(candidate.closestDepth) || candidate.closestDepth < 0 || candidate.closestDepth > 1) {
      throw new RangeError(`Occlusion candidate ${index} closestDepth must be in [0, 1].`);
    }
    if (!Number.isFinite(candidate.bias ?? 0) || (candidate.bias ?? 0) < 0) {
      throw new RangeError(`Occlusion candidate ${index} bias must be non-negative.`);
    }
    const base = index * 8;
    words[base] = bounds[0];
    words[base + 1] = bounds[1];
    words[base + 2] = bounds[2];
    words[base + 3] = bounds[3];
    floats[base + 4] = candidate.closestDepth;
    floats[base + 5] = candidate.bias ?? 0;
    floats[base + 6] = 0;
    floats[base + 7] = 0;
  });
  return new Uint32Array(buffer);
}

export function isOccludedByHiZ(candidate, levels, { bias = candidate?.bias ?? 0 } = {}) {
  if (!Array.isArray(levels) || levels.length === 0) throw new TypeError("Hi-Z levels must be a non-empty array.");
  if (!candidate || !Number.isInteger(candidate.minX) || !Number.isInteger(candidate.minY) ||
      !Number.isInteger(candidate.maxX) || !Number.isInteger(candidate.maxY) ||
      candidate.minX < 0 || candidate.minY < 0 ||
      candidate.maxX < candidate.minX || candidate.maxY < candidate.minY) {
    throw new TypeError("Occlusion candidate has invalid bounds.");
  }
  if (!Number.isFinite(candidate.closestDepth) || candidate.closestDepth < 0 || candidate.closestDepth > 1 ||
      !Number.isFinite(bias) || bias < 0) {
    throw new RangeError("Occlusion candidate depth/bias is invalid.");
  }
  const base = levels[0];
  if (!base || !Number.isInteger(base.width) || !Number.isInteger(base.height) ||
      candidate.maxX >= base.width || candidate.maxY >= base.height) {
    throw new RangeError("Occlusion candidate exceeds the Hi-Z base dimensions.");
  }
  const mip = selectHiZMipForBounds(candidate.minX, candidate.minY, candidate.maxX, candidate.maxY, levels.length);
  const level = levels[mip];
  if (!level || !Number.isInteger(level.width) || !Number.isInteger(level.height) ||
      !(level.data instanceof Float32Array) || level.data.length !== level.width * level.height) {
    throw new TypeError(`Hi-Z mip ${mip} must contain width, height and Float32Array data.`);
  }
  const scale = 2 ** mip;
  const minX = Math.floor(candidate.minX / scale);
  const minY = Math.floor(candidate.minY / scale);
  const maxX = Math.floor(candidate.maxX / scale);
  const maxY = Math.floor(candidate.maxY / scale);
  if (maxX >= level.width || maxY >= level.height || maxX - minX + 1 > 16 || maxY - minY + 1 > 16) {
    return false;
  }
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const maximumOccluderDepth = level.data[y * level.width + x];
      if (!Number.isFinite(maximumOccluderDepth) || maximumOccluderDepth >= candidate.closestDepth - bias) {
        return false;
      }
    }
  }
  return true;
}