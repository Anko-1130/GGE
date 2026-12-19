import {
  ClampToEdgeWrapping,
  Data3DTexture,
  FloatType,
  LinearFilter,
  NoColorSpace,
  RGBAFormat
} from "three/webgpu";
import { float, screenUV, texture, texture3D, vec3, vec4 } from "three/tsl";

export function createLensGhostTextures(lut) {
  if (!lut || !Number.isSafeInteger(lut.width) || lut.width < 1 ||
      !Number.isSafeInteger(lut.height) || lut.height < 1 ||
      !Number.isSafeInteger(lut.depth) || lut.depth < 1 ||
      !Array.isArray(lut.channelData) || lut.channelData.length !== 3) {
    throw new TypeError("Lens ghost LUT must contain three wavelength-specific 3D maps.");
  }
  const expectedLength = lut.width * lut.height * lut.depth * 4;
  const textures = [];
  try {
    for (let channel = 0; channel < 3; channel += 1) {
      const data = lut.channelData[channel];
      if (!(data instanceof Float32Array) || data.length !== expectedLength) {
        throw new RangeError("Lens ghost channel " + channel + " has an invalid 3D footprint.");
      }
      const map = new Data3DTexture(data, lut.width, lut.height, lut.depth, RGBAFormat, FloatType);
      map.name = "GGE Physically Traced Lens Ghost LUT " + channel;
      map.minFilter = LinearFilter;
      map.magFilter = LinearFilter;
      map.wrapS = ClampToEdgeWrapping;
      map.wrapT = ClampToEdgeWrapping;
      map.wrapR = ClampToEdgeWrapping;
      map.generateMipmaps = false;
      map.colorSpace = NoColorSpace;
      map.unpackAlignment = 1;
      map.needsUpdate = true;
      textures.push(map);
    }
  } catch (error) {
    for (const map of textures) map.dispose();
    throw error;
  }
  return Object.freeze(textures);
}

/**
 * Adds reciprocal two-surface internal-reflection ghosts. Every wavelength
 * samples its own refractive-index-dispersed ray-traced lookup coordinates.
 * The operation remains scene-linear and is placed before ACES 2.
 */
export function createPhysicalLensGhostNode(inputNode, ghostTextures, {
  intensity = 1
} = {}) {
  if (!inputNode?.isNode || !Array.isArray(ghostTextures) || ghostTextures.length !== 3 ||
      ghostTextures.some(map => !map?.isTexture || map.image?.depth < 1)) {
    throw new TypeError("Physical lens ghosts require a color node and three 3D ray-traced lookup textures.");
  }
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 128) {
    throw new RangeError("Physical lens ghost intensity must be in [0, 128].");
  }
  const [redTexture, greenTexture, blueTexture] = ghostTextures;
  const pairCount = redTexture.image.depth;
  if (ghostTextures.some(map =>
    map.image.width !== redTexture.image.width ||
    map.image.height !== redTexture.image.height ||
    map.image.depth !== pairCount
  )) {
    throw new RangeError("Physical lens ghost channel dimensions must match.");
  }

  const redMap = texture3D(redTexture);
  const greenMap = texture3D(greenTexture);
  const blueMap = texture3D(blueTexture);
  const source = texture(inputNode);
  let ghost = vec3(0);
  for (let pair = 0; pair < pairCount; pair += 1) {
    const coordinate = vec3(
      screenUV.x,
      screenUV.y,
      float((pair + 0.5) / pairCount)
    );
    const redLookup = redMap.sample(coordinate);
    const greenLookup = greenMap.sample(coordinate);
    const blueLookup = blueMap.sample(coordinate);
    const red = source.sample(redLookup.rg).r.mul(redLookup.b);
    const green = source.sample(greenLookup.rg).g.mul(greenLookup.b);
    const blue = source.sample(blueLookup.rg).b.mul(blueLookup.b);
    ghost = ghost.add(vec3(red, green, blue));
  }
  const original = inputNode.sample(screenUV);
  return vec4(original.rgb.add(ghost.mul(intensity)), original.a);
}
