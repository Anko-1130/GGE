import {
  ClampToEdgeWrapping,
  Data3DTexture,
  HalfFloatType,
  LinearFilter,
  NoColorSpace,
  RGBAFormat,
  RedFormat,
  UnsignedByteType,
  Vector3
} from "three/webgpu";
import {
  array,
  float,
  getShIrradianceAt,
  normalWorld,
  positionWorld,
  smoothstep,
  texture3D,
  uniform,
  vec3,
  context
} from "three/tsl";
import { ProbeGrid } from "./ProbeGrid.js";
import { ProbeVolume } from "./ProbeVolume.js";
import { DDGI_PROBE_CLASS } from "./DDGIUpdate.js";

const SH_COEFFICIENT_COUNT = 9;
const SH_CHANNEL_COUNT = 27;
const PACKED_SH_SLICE_COUNT = 7;
const PADDING_SLICES = 1;
const STATE_WORDS = 8;
const SH_WORDS_PER_PROBE = SH_COEFFICIENT_COUNT * 4;
const MOMENT_WORDS_PER_PROBE = SH_COEFFICIENT_COUNT * 2;

const floatScratch = new ArrayBuffer(4);
const floatScratchView = new DataView(floatScratch);

/** Convert a finite float32 value to IEEE-754 binary16 with round-to-nearest-even. */
export function float32ToFloat16(value) {
  if (!Number.isFinite(value)) throw new TypeError("DDGI atlas values must be finite.");
  floatScratchView.setFloat32(0, value, true);
  const bits = floatScratchView.getUint32(0, true);
  const sign = (bits >>> 16) & 0x8000;
  let exponent = ((bits >>> 23) & 0xff) - 112;
  let mantissa = bits & 0x7fffff;

  if (exponent <= 0) {
    if (exponent < -10) return sign;
    mantissa |= 0x800000;
    const shift = 14 - exponent;
    let halfMantissa = mantissa >>> shift;
    const remainderMask = (1 << shift) - 1;
    const remainder = mantissa & remainderMask;
    const halfway = 1 << (shift - 1);
    if (remainder > halfway || (remainder === halfway && (halfMantissa & 1))) halfMantissa += 1;
    return sign | halfMantissa;
  }

  if (exponent >= 31) return sign | 0x7bff;
  mantissa += 0x1000;
  if (mantissa & 0x800000) {
    mantissa = 0;
    exponent += 1;
    if (exponent >= 31) return sign | 0x7bff;
  }
  return sign | (exponent << 10) | (mantissa >>> 13);
}

function validateProbeVolume(volume) {
  if (!volume?.grid || !(volume.coefficients instanceof Float32Array) ||
      !(volume.validity instanceof Float32Array)) {
    throw new TypeError("DDGI material bridge requires a ProbeVolume.");
  }
  const { dimensions, count } = volume.grid;
  if (!Array.isArray(dimensions) || dimensions.length !== 3 ||
      dimensions.some((v) => !Number.isInteger(v) || v < 1) ||
      !Number.isInteger(count) || count !== dimensions[0] * dimensions[1] * dimensions[2]) {
    throw new TypeError("DDGI ProbeVolume has an invalid grid layout.");
  }
  if (volume.coefficients.length !== count * SH_CHANNEL_COUNT || volume.validity.length !== count ||
      !(volume.relocations instanceof Float32Array) || volume.relocations.length !== count * 3 ||
      (volume.visibilityMoments !== null &&
        (!(volume.visibilityMoments instanceof Float32Array) || volume.visibilityMoments.length !== count * 18))) {
    throw new RangeError("DDGI ProbeVolume data does not match its grid.");
  }
  if (!volume.coefficients.every(Number.isFinite) ||
      !volume.relocations.every(Number.isFinite) ||
      (volume.visibilityMoments && !volume.visibilityMoments.every(Number.isFinite)) ||
      !volume.validity.every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) {
    throw new RangeError("DDGI ProbeVolume contains invalid coefficients or validity weights outside [0, 1].");
  }
}

/**
 * Pack nine RGB SH coefficients per probe into the seven RGBA 3D slices used
 * by Three.js LightProbeGridNode. Each coefficient sub-volume has edge padding
 * so trilinear filtering cannot bleed into an adjacent SH coefficient slice.
 */
export function packDDGIProbeAtlas(volume) {
  validateProbeVolume(volume);
  const [width, height, probeDepth] = volume.grid.dimensions;
  const subvolumeDepth = probeDepth + PADDING_SLICES * 2;
  const depth = PACKED_SH_SLICE_COUNT * subvolumeDepth;
  const data = new Uint16Array(width * height * depth * 4);
  const momentDepth = 5 * subvolumeDepth;
  const momentsData = new Uint16Array(width * height * momentDepth * 4);
  const relocationsData = new Uint16Array(width * height * probeDepth * 4);
  const validityData = new Uint8Array(volume.grid.count);
  const coefficients = volume.coefficients;
  const validity = volume.validity;
  for (let probe = 0; probe < validity.length; probe += 1) {
    validityData[probe] = Math.round(validity[probe] * 255);
    const relocationOffset = probe * 4;
    relocationsData[relocationOffset] = float32ToFloat16(volume.relocations[probe * 3]);
    relocationsData[relocationOffset + 1] = float32ToFloat16(volume.relocations[probe * 3 + 1]);
    relocationsData[relocationOffset + 2] = float32ToFloat16(volume.relocations[probe * 3 + 2]);
    relocationsData[relocationOffset + 3] = 0x3c00;
  }

  for (let slice = 0; slice < PACKED_SH_SLICE_COUNT; slice += 1) {
    const sliceBase = slice * subvolumeDepth;
    for (let z = 0; z < probeDepth; z += 1) {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const probeIndex = volume.grid.getIndex(x, y, z);
          const outputOffset = (((sliceBase + z + PADDING_SLICES) * height + y) * width + x) * 4;
          const coefficientOffset = probeIndex * SH_CHANNEL_COUNT;
          for (let channel = 0; channel < 4; channel += 1) {
            const coefficientChannel = slice * 4 + channel;
            const value = coefficientChannel < SH_CHANNEL_COUNT
              ? coefficients[coefficientOffset + coefficientChannel] * validity[probeIndex]
              : 0;
            data[outputOffset + channel] = float32ToFloat16(value);
          }
        }
      }
    }

    const first = (sliceBase + PADDING_SLICES) * width * height * 4;
    const last = (sliceBase + probeDepth) * width * height * 4;
    const leadingPadding = sliceBase * width * height * 4;
    const trailingPadding = (sliceBase + probeDepth + 1) * width * height * 4;
    data.set(data.subarray(first, first + width * height * 4), leadingPadding);
    data.set(data.subarray(last, last + width * height * 4), trailingPadding);
  }

  if (volume.visibilityMoments) {
    for (let slice = 0; slice < 5; slice += 1) {
      const sliceBase = slice * subvolumeDepth;
      for (let z = 0; z < probeDepth; z += 1) {
        for (let y = 0; y < height; y += 1) {
          for (let x = 0; x < width; x += 1) {
            const probeIndex = volume.grid.getIndex(x, y, z);
            const target = (((sliceBase + z + PADDING_SLICES) * height + y) * width + x) * 4;
            for (let channel = 0; channel < 4; channel += 1) {
              const coefficient = slice * 2 + Math.floor(channel / 2);
              const component = channel % 2;
              const value = coefficient < SH_COEFFICIENT_COUNT
                ? volume.visibilityMoments[probeIndex * 18 + coefficient * 2 + component]
                : 0;
              momentsData[target + channel] = float32ToFloat16(value);
            }
          }
        }
      }
      const first = (sliceBase + PADDING_SLICES) * width * height * 4;
      const last = (sliceBase + probeDepth) * width * height * 4;
      const leadingPadding = sliceBase * width * height * 4;
      const trailingPadding = (sliceBase + probeDepth + 1) * width * height * 4;
      momentsData.set(momentsData.subarray(first, first + width * height * 4), leadingPadding);
      momentsData.set(momentsData.subarray(last, last + width * height * 4), trailingPadding);
    }
  }

  return Object.freeze({
    data, momentsData, relocationsData, validityData,
    width, height, depth, momentDepth, subvolumeDepth,
    hasVisibilityMoments: volume.visibilityMoments !== null
  });
}

function toArrayBuffer(value, name) {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  }
  throw new TypeError(`DDGI readback ${name} must be an ArrayBuffer or typed array.`);
}

/** Convert DDGIUpdatePass readback buffers to the CPU volume consumed by the material atlas. */
export function createProbeVolumeFromGPUReadback(grid, readback) {
  if (!grid || !Number.isInteger(grid.count) || grid.count < 1) {
    throw new TypeError("DDGI GPU readback requires a valid ProbeGrid.");
  }
  if (!readback || typeof readback !== "object") throw new TypeError("DDGI GPU readback is required.");
  const irradianceBuffer = toArrayBuffer(readback.irradiance, "irradiance");
  const stateBuffer = toArrayBuffer(readback.probeStates, "probeStates");
  const momentBuffer = toArrayBuffer(readback.distanceMoments, "distanceMoments");
  if (irradianceBuffer.byteLength !== grid.count * SH_WORDS_PER_PROBE * 4) {
    throw new RangeError("DDGI irradiance readback byte length does not match the probe grid.");
  }
  if (momentBuffer.byteLength !== grid.count * MOMENT_WORDS_PER_PROBE * 4) {
    throw new RangeError("DDGI distance-moment readback byte length does not match the probe grid.");
  }
  if (stateBuffer.byteLength !== grid.count * STATE_WORDS * 4) {
    throw new RangeError("DDGI probe-state readback byte length does not match the probe grid.");
  }

  const gpuSH = new Float32Array(irradianceBuffer);
  const states = new Uint32Array(stateBuffer);
  const stateFloats = new Float32Array(stateBuffer);
  const gpuMoments = new Float32Array(momentBuffer);
  const coefficients = new Float32Array(grid.count * SH_CHANNEL_COUNT);
  const visibilityMoments = new Float32Array(grid.count * MOMENT_WORDS_PER_PROBE);
  const relocations = new Float32Array(grid.count * 3);
  const validity = new Float32Array(grid.count);

  for (let probe = 0; probe < grid.count; probe += 1) {
    const gpuOffset = probe * SH_WORDS_PER_PROBE;
    const targetOffset = probe * SH_CHANNEL_COUNT;
    for (let coefficient = 0; coefficient < SH_COEFFICIENT_COUNT; coefficient += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        coefficients[targetOffset + coefficient * 3 + channel] =
          gpuSH[gpuOffset + coefficient * 4 + channel];
      }
    }
    const stateOffset = probe * STATE_WORDS;
    const classification = states[stateOffset + 4];
    validity[probe] = classification === DDGI_PROBE_CLASS.ACTIVE ? 1 : 0;
    relocations.set(stateFloats.subarray(stateOffset, stateOffset + 3), probe * 3);
    visibilityMoments.set(
      gpuMoments.subarray(probe * MOMENT_WORDS_PER_PROBE, (probe + 1) * MOMENT_WORDS_PER_PROBE),
      probe * MOMENT_WORDS_PER_PROBE
    );
  }

  return new ProbeVolume(grid, { coefficients, validity, visibilityMoments, relocations });
}

export class DDGIMaterialBridge {
  constructor() {
    this.texture = new Data3DTexture(new Uint16Array(2 * 2 * 28 * 4), 2, 2, 28);
    this.texture.format = RGBAFormat;
    this.texture.type = HalfFloatType;
    this.texture.minFilter = LinearFilter;
    this.texture.magFilter = LinearFilter;
    this.texture.wrapS = ClampToEdgeWrapping;
    this.texture.wrapT = ClampToEdgeWrapping;
    this.texture.wrapR = ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.unpackAlignment = 1;
    this.texture.colorSpace = NoColorSpace;
    this.texture.needsUpdate = true;
    this.validityTexture = new Data3DTexture(new Uint8Array(2 * 2 * 2), 2, 2, 2);
    this.validityTexture.format = RedFormat;
    this.validityTexture.type = UnsignedByteType;
    this.validityTexture.minFilter = LinearFilter;
    this.validityTexture.magFilter = LinearFilter;
    this.validityTexture.wrapS = ClampToEdgeWrapping;
    this.validityTexture.wrapT = ClampToEdgeWrapping;
    this.validityTexture.wrapR = ClampToEdgeWrapping;
    this.validityTexture.generateMipmaps = false;
    this.validityTexture.unpackAlignment = 1;
    this.validityTexture.colorSpace = NoColorSpace;
    this.validityTexture.needsUpdate = true;
    this.momentsTexture = new Data3DTexture(new Uint16Array(2 * 2 * 20 * 4), 2, 2, 20);
    this.momentsTexture.format = RGBAFormat;
    this.momentsTexture.type = HalfFloatType;
    this.momentsTexture.minFilter = LinearFilter;
    this.momentsTexture.magFilter = LinearFilter;
    this.momentsTexture.wrapS = ClampToEdgeWrapping;
    this.momentsTexture.wrapT = ClampToEdgeWrapping;
    this.momentsTexture.wrapR = ClampToEdgeWrapping;
    this.momentsTexture.generateMipmaps = false;
    this.momentsTexture.unpackAlignment = 1;
    this.momentsTexture.colorSpace = NoColorSpace;
    this.momentsTexture.needsUpdate = true;
    this.relocationTexture = new Data3DTexture(new Uint16Array(2 * 2 * 2 * 4), 2, 2, 2);
    this.relocationTexture.format = RGBAFormat;
    this.relocationTexture.type = HalfFloatType;
    this.relocationTexture.minFilter = LinearFilter;
    this.relocationTexture.magFilter = LinearFilter;
    this.relocationTexture.wrapS = ClampToEdgeWrapping;
    this.relocationTexture.wrapT = ClampToEdgeWrapping;
    this.relocationTexture.wrapR = ClampToEdgeWrapping;
    this.relocationTexture.generateMipmaps = false;
    this.relocationTexture.unpackAlignment = 1;
    this.relocationTexture.colorSpace = NoColorSpace;
    this.relocationTexture.needsUpdate = true;
    this.visibilityEnabledUniform = uniform(0);

    this.originUniform = uniform(new Vector3());
    this.resolutionUniform = uniform(new Vector3(2, 2, 2));
    this.spacingUniform = uniform(1);
    this.intensityUniform = uniform(1);
    this.intensity = 1;
    this.grid = new ProbeGrid({ dimensions: [2, 2, 2] });
    this.hasVolume = false;
    this.onActivationChanged = null;
    this.disposed = false;

    this.irradianceNode = this.#createIrradianceNode();
    this.contextNode = context({
      getGI: (inputNode, frameContext) => this.getGI(inputNode, frameContext)
    });
  }

  #createIrradianceNode() {
    const textureNode = texture3D(this.texture);
    const validityNode = texture3D(this.validityTexture);
    const momentsNode = texture3D(this.momentsTexture);
    const relocationNode = texture3D(this.relocationTexture);
    const resolution = this.resolutionUniform;
    const uvw = positionWorld.sub(this.originUniform)
      .div(this.spacingUniform)
      .add(vec3(0.5))
      .div(resolution);
    const halfTexel = vec3(0.5).div(resolution);
    const clampedUVW = uvw.clamp(halfTexel, halfTexel.oneMinus());
    const paddedDepth = resolution.z.add(2);
    const atlasDepth = paddedDepth.mul(PACKED_SH_SLICE_COUNT);
    const momentAtlasDepth = paddedDepth.mul(5);
    const baseZ = clampedUVW.z.mul(resolution.z).add(PADDING_SLICES);

    const sampleSlice = (slice) => textureNode.sample(vec3(
      clampedUVW.x,
      clampedUVW.y,
      baseZ.add(paddedDepth.mul(slice)).div(atlasDepth)
    ));

    const s0 = sampleSlice(0);
    const s1 = sampleSlice(1);
    const s2 = sampleSlice(2);
    const s3 = sampleSlice(3);
    const s4 = sampleSlice(4);
    const s5 = sampleSlice(5);
    const s6 = sampleSlice(6);
    const coefficients = array([
      s0.xyz,
      vec3(s0.w, s1.xy),
      vec3(s1.zw, s2.x),
      s2.yzw,
      s3.xyz,
      vec3(s3.w, s4.xy),
      vec3(s4.zw, s5.x),
      s5.yzw,
      s6.xyz
    ]);

    // Invalid probes are represented by zero SH. Divide by the interpolated
    // confidence weight so the remaining active probes are renormalized rather
    // than darkening the result near inactive cells.
    const activeWeight = validityNode.sample(clampedUVW).r.max(1e-4);
    const nearestProbe = positionWorld.sub(this.originUniform)
      .div(this.spacingUniform)
      .add(vec3(0.5))
      .floor()
      .clamp(vec3(0), resolution.sub(vec3(1)));
    const nearestUVW = nearestProbe.add(vec3(0.5)).div(resolution);
    const relocation = relocationNode.sample(nearestUVW).xyz;
    const probePosition = this.originUniform.add(nearestProbe.mul(this.spacingUniform)).add(relocation);
    const probeToPoint = positionWorld.sub(probePosition);
    const pointDistance = probeToPoint.length();
    const direction = probeToPoint.div(pointDistance.max(1e-4));
    const m0 = momentsNode.sample(vec3(clampedUVW.x, clampedUVW.y, baseZ.add(paddedDepth.mul(0)).div(momentAtlasDepth)));
    const m1 = momentsNode.sample(vec3(clampedUVW.x, clampedUVW.y, baseZ.add(paddedDepth.mul(1)).div(momentAtlasDepth)));
    const m2 = momentsNode.sample(vec3(clampedUVW.x, clampedUVW.y, baseZ.add(paddedDepth.mul(2)).div(momentAtlasDepth)));
    const m3 = momentsNode.sample(vec3(clampedUVW.x, clampedUVW.y, baseZ.add(paddedDepth.mul(3)).div(momentAtlasDepth)));
    const m4 = momentsNode.sample(vec3(clampedUVW.x, clampedUVW.y, baseZ.add(paddedDepth.mul(4)).div(momentAtlasDepth)));
    const meanCoefficients = array([m0.x, m0.z, m1.x, m1.z, m2.x, m2.z, m3.x, m3.z, m4.x]);
    const secondCoefficients = array([m0.y, m0.w, m1.y, m1.w, m2.y, m2.w, m3.y, m3.w, m4.y]);
    const basis = array([
      float(0.2820947918),
      direction.y.mul(0.4886025119),
      direction.z.mul(0.4886025119),
      direction.x.mul(0.4886025119),
      direction.x.mul(direction.y).mul(1.0925484306),
      direction.y.mul(direction.z).mul(1.0925484306),
      direction.z.mul(direction.z).mul(3).sub(1).mul(0.3153915653),
      direction.x.mul(direction.z).mul(1.0925484306),
      direction.x.mul(direction.x).sub(direction.y.mul(direction.y)).mul(0.5462742153)
    ]);
    let meanDistance = float(0);
    let meanSquaredDistance = float(0);
    for (let coefficient = 0; coefficient < SH_COEFFICIENT_COUNT; coefficient += 1) {
      meanDistance = meanDistance.add(meanCoefficients.element(coefficient).mul(basis.element(coefficient)));
      meanSquaredDistance = meanSquaredDistance.add(secondCoefficients.element(coefficient).mul(basis.element(coefficient)));
    }
    meanDistance = meanDistance.max(0);
    meanSquaredDistance = meanSquaredDistance.max(meanDistance.mul(meanDistance));
    const variance = meanSquaredDistance.sub(meanDistance.mul(meanDistance)).max(1e-4);
    const distanceDelta = pointDistance.sub(meanDistance).sub(0.02).max(0);
    const chebyshev = variance.div(variance.add(distanceDelta.mul(distanceDelta)));
    const directionalVisibility = meanDistance.add(0.02).greaterThanEqual(pointDistance)
      .select(float(1), smoothstep(float(0.2), float(1), chebyshev));
    const visibility = this.visibilityEnabledUniform.greaterThan(0.5)
      .select(directionalVisibility, float(1));
    return getShIrradianceAt(normalWorld, coefficients)
      .max(vec3(0))
      .div(activeWeight)
      .mul(this.intensityUniform)
      .mul(visibility);
  }

  setProbeVolume(volume, { intensity = this.intensity } = {}) {
    this.#assertActive();
    validateProbeVolume(volume);
    if (!Number.isFinite(intensity) || intensity < 0 || intensity > 16) {
      throw new RangeError("DDGI material intensity must be finite and in [0, 16].");
    }
    const packed = packDDGIProbeAtlas(volume);
    this.texture.image = {
      data: packed.data,
      width: packed.width,
      height: packed.height,
      depth: packed.depth
    };
    this.texture.needsUpdate = true;
    this.momentsTexture.image = {
      data: packed.momentsData,
      width: packed.width,
      height: packed.height,
      depth: packed.momentDepth
    };
    this.momentsTexture.needsUpdate = true;
    this.relocationTexture.image = {
      data: packed.relocationsData,
      width: packed.width,
      height: packed.height,
      depth: volume.grid.dimensions[2]
    };
    this.relocationTexture.needsUpdate = true;
    this.visibilityEnabledUniform.value = packed.hasVisibilityMoments ? 1 : 0;
    this.validityTexture.image = {
      data: packed.validityData,
      width: packed.width,
      height: packed.height,
      depth: volume.grid.dimensions[2]
    };
    this.validityTexture.needsUpdate = true;
    this.grid = volume.grid;
    this.originUniform.value.set(...volume.grid.origin);
    this.resolutionUniform.value.set(...volume.grid.dimensions);
    this.spacingUniform.value = volume.grid.spacing;
    this.intensity = intensity;
    this.intensityUniform.value = intensity;
    if (!this.hasVolume) {
      this.hasVolume = true;
      this.onActivationChanged?.(true);
    }
    return this;
  }

  getGI(inputNode = null, { material } = {}) {
    this.#assertActive();
    if (!this.hasVolume || material?.transparent === true) return inputNode;
    return inputNode !== null ? inputNode.add(this.irradianceNode) : this.irradianceNode;
  }

  updateFromGPUReadback(grid, readback, options = {}) {
    const volume = createProbeVolumeFromGPUReadback(grid, readback);
    this.setProbeVolume(volume, options);
    return volume;
  }

  clearProbeVolume() {
    this.#assertActive();
    if (!this.hasVolume) return false;
    this.hasVolume = false;
    this.onActivationChanged?.(false);
    return true;
  }

  #assertActive() {
    if (this.disposed) throw new Error("DDGIMaterialBridge has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.texture.dispose();
    this.validityTexture.dispose();
    this.momentsTexture.dispose();
    this.relocationTexture.dispose();
    this.hasVolume = false;
    this.onActivationChanged = null;
    this.disposed = true;
  }
}
