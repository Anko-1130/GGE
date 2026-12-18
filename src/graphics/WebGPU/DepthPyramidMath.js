export function getDepthPyramidMipCount(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError("Depth pyramid dimensions must be positive integers.");
  }
  return Math.floor(Math.log2(Math.max(width, height))) + 1;
}