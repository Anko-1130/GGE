const FORMAT_BYTES_PER_TEXEL = Object.freeze({
  r8unorm: 1, r8snorm: 1, r8uint: 1, r8sint: 1, stencil8: 1,
  rg8unorm: 2, rg8snorm: 2, rg8uint: 2, rg8sint: 2,
  rgba8unorm: 4, "rgba8unorm-srgb": 4, bgra8unorm: 4, "bgra8unorm-srgb": 4,
  rgba8snorm: 4, rgba8uint: 4, rgba8sint: 4,
  r16uint: 2, r16sint: 2, r16float: 2,
  rg16uint: 4, rg16sint: 4, rg16float: 4,
  rgba16uint: 8, rgba16sint: 8, rgba16float: 8,
  r32uint: 4, r32sint: 4, r32float: 4,
  rg32uint: 8, rg32sint: 8, rg32float: 8,
  rgba32uint: 16, rgba32sint: 16, rgba32float: 16,
  depth16unorm: 2, depth32float: 4
});

function normalizeExtent(size) {
  if (typeof size === "number") return [size, 1, 1];
  if (Array.isArray(size)) return [size[0], size[1] ?? 1, size[2] ?? 1];
  if (size && typeof size === "object") {
    return [size.width, size.height ?? 1, size.depthOrArrayLayers ?? 1];
  }
  return null;
}

/**
 * Returns a nominal allocation estimate in bytes for known uncompressed formats.
 * Returns null for formats whose block layout or implementation-dependent storage
 * size cannot be represented accurately by this estimator.
 */
export function estimateTextureBytes(descriptor) {
  if (!descriptor || typeof descriptor !== "object") {
    throw new TypeError("Texture memory estimation requires a texture descriptor.");
  }
  const extent = normalizeExtent(descriptor.size);
  if (!extent || extent.some((value) => !Number.isSafeInteger(value) || value < 1)) {
    throw new RangeError("Texture dimensions must be positive safe integers.");
  }
  const format = descriptor.format;
  const bytesPerTexel = FORMAT_BYTES_PER_TEXEL[format];
  if (!bytesPerTexel) return null;

  const dimension = descriptor.dimension ?? "2d";
  if (!["1d", "2d", "3d"].includes(dimension)) {
    throw new TypeError(`Unsupported texture dimension "${dimension}".`);
  }
  const mipLevelCount = descriptor.mipLevelCount ?? 1;
  const sampleCount = descriptor.sampleCount ?? 1;
  if (!Number.isSafeInteger(mipLevelCount) || mipLevelCount < 1 ||
      !Number.isSafeInteger(sampleCount) || sampleCount < 1) {
    throw new RangeError("Texture mip and sample counts must be positive safe integers.");
  }
  if (dimension === "1d" && (extent[1] !== 1 || extent[2] !== 1)) {
    throw new RangeError("A 1D texture must have height and depth equal to one.");
  }
  if (dimension === "3d" && sampleCount !== 1) {
    throw new RangeError("3D textures cannot be multisampled.");
  }
  if (sampleCount > 1 && mipLevelCount !== 1) {
    throw new RangeError("Multisampled textures must have exactly one mip level.");
  }
  const largestDimension = dimension === "1d"
    ? extent[0]
    : dimension === "3d" ? Math.max(...extent) : Math.max(extent[0], extent[1]);
  const maximumMipLevels = Math.floor(Math.log2(largestDimension)) + 1;
  if (mipLevelCount > maximumMipLevels) {
    throw new RangeError("Texture mip level count exceeds its dimensions.");
  }

  let totalBytes = 0;
  for (let level = 0; level < mipLevelCount; level += 1) {
    const width = Math.max(1, Math.floor(extent[0] / (2 ** level)));
    const height = dimension === "1d" ? 1 : Math.max(1, Math.floor(extent[1] / (2 ** level)));
    const depth = dimension === "3d"
      ? Math.max(1, Math.floor(extent[2] / (2 ** level)))
      : extent[2];
    totalBytes += width * height * depth * bytesPerTexel * sampleCount;
    if (!Number.isSafeInteger(totalBytes)) return null;
  }
  return totalBytes;
}
