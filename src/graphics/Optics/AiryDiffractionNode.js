import {
  DataTexture,
  FloatType,
  NearestFilter,
  NoColorSpace,
  RGBAFormat
} from "three/webgpu";
import { clamp, float, max, screenUV, texture, vec2, vec3, vec4 } from "three/tsl";

export function createAiryKernelTexture(kernel) {
  if (!kernel || !(kernel.records instanceof Float32Array) ||
      !Number.isSafeInteger(kernel.sampleCount) || kernel.sampleCount < 1 ||
      !Number.isSafeInteger(kernel.radiusPixels) || kernel.radiusPixels < 1) {
    throw new TypeError("A valid normalized Airy PSF kernel is required.");
  }
  const diameter = kernel.radiusPixels * 2 + 1;
  if (kernel.sampleCount !== diameter * diameter || kernel.records.length !== kernel.sampleCount * 6) {
    throw new RangeError("Airy PSF records must form a complete square footprint.");
  }
  const pixels = new Float32Array(kernel.sampleCount * 4);
  const covered = new Uint8Array(kernel.sampleCount);
  for (let index = 0; index < kernel.sampleCount; index += 1) {
    const source = index * 6;
    const x = kernel.records[source];
    const y = kernel.records[source + 1];
    const destination = (y + kernel.radiusPixels) * diameter + x + kernel.radiusPixels;
    if (!Number.isInteger(x) || !Number.isInteger(y) ||
        Math.abs(x) > kernel.radiusPixels || Math.abs(y) > kernel.radiusPixels ||
        covered[destination]) {
      throw new TypeError("Airy PSF kernel contains invalid or duplicate coordinates.");
    }
    covered[destination] = 1;
    const target = destination * 4;
    pixels[target] = kernel.records[source + 2];
    pixels[target + 1] = kernel.records[source + 3];
    pixels[target + 2] = kernel.records[source + 4];
    pixels[target + 3] = 1;
  }
  if (covered.some((value) => value !== 1)) throw new RangeError("Airy PSF kernel has missing sample coordinates.");
  const result = new DataTexture(pixels, diameter, diameter, RGBAFormat, FloatType);
  result.name = "GGE Normalized Chromatic Airy PSF";
  result.minFilter = NearestFilter;
  result.magFilter = NearestFilter;
  result.generateMipmaps = false;
  result.colorSpace = NoColorSpace;
  result.flipY = false;
  result.needsUpdate = true;
  return result;
}

export function createAiryDiffractionNode(inputNode, kernelTexture, {
  width,
  height,
  radiusPixels
} = {}) {
  if (!inputNode?.isNode || !kernelTexture?.isTexture) {
    throw new TypeError("Airy diffraction requires a TSL color node and PSF texture.");
  }
  if (!Number.isSafeInteger(width) || width < 1 ||
      !Number.isSafeInteger(height) || height < 1 ||
      !Number.isSafeInteger(radiusPixels) || radiusPixels < 1 || radiusPixels > 32) {
    throw new RangeError("Airy diffraction dimensions and radius are invalid.");
  }
  const diameter = radiusPixels * 2 + 1;
  const kernel = texture(kernelTexture);
  const center = inputNode.sample(screenUV);
  let sum = vec3(0);
  let totalWeight = vec3(0);
  for (let y = -radiusPixels; y <= radiusPixels; y += 1) {
    for (let x = -radiusPixels; x <= radiusPixels; x += 1) {
      const kernelUV = vec2(
        float(x + radiusPixels + 0.5).div(diameter),
        float(y + radiusPixels + 0.5).div(diameter)
      );
      const weight = kernel.sample(kernelUV).rgb;
      const offset = vec2(float(x / width), float(y / height));
      const sampleUV = clamp(screenUV.add(offset), vec2(0), vec2(1));
      sum = sum.add(inputNode.sample(sampleUV).rgb.mul(weight));
      totalWeight = totalWeight.add(weight);
    }
  }
  return vec4(sum.div(max(totalWeight, vec3(1e-6))), center.a);
}
