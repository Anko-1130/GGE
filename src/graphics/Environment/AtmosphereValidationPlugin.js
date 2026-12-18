import { AtmosphereTransmittanceLUT } from "./AtmosphereTransmittanceLUT.js";
import { AtmosphereSkyViewLUT } from "./AtmosphereSkyViewLUT.js";
import { DataTexture, EquirectangularReflectionMapping, HalfFloatType, LinearFilter, RepeatWrapping, ClampToEdgeWrapping, RGBAFormat } from "three/webgpu";

function halfToFloat(value) {
  const sign = (value & 0x8000) ? -1 : 1;
  const exponent = (value >> 10) & 0x1f;
  const mantissa = value & 0x03ff;
  if (exponent === 0) return sign * mantissa * 2 ** -24;
  if (exponent === 0x1f) return mantissa === 0 ? sign * Infinity : NaN;
  return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15);
}

export class AtmosphereValidationPlugin {
  constructor() {
    this.name = "physical-atmosphere-lut-validation";
    this.dependencies = ["wgsl-shader-validation"];
    this.lut = null;
    this.skyView = null;
    this.backgroundTexture = null;
  }

  async initialize({ engine, device }) {
    this.lut = new AtmosphereTransmittanceLUT(device);
    const texture = await this.lut.generate(64, 16);
    const samples = await this.lut.readback();
    if (samples.length !== 64 * 16 * 4) {
      throw new Error("Atmosphere LUT readback returned an invalid pixel count.");
    }

    let nonZeroTransmission = 0;
    for (let pixel = 0; pixel < 64 * 16; pixel += 1) {
      const offset = pixel * 4;
      if (samples[offset + 3] !== 0x3c00) {
        throw new Error("Atmosphere LUT alpha channel did not preserve its opaque sentinel.");
      }
      for (let channel = 0; channel < 3; channel += 1) {
        const value = halfToFloat(samples[offset + channel]);
        if (!Number.isFinite(value) || value < 0 || value > 1.001) {
          throw new Error("Atmosphere LUT produced an invalid transmittance value.");
        }
        if (value > 0) nonZeroTransmission += 1;
      }
    }
    if (nonZeroTransmission === 0) {
      throw new Error("Atmosphere LUT produced no transmitted light.");
    }

    this.skyView = new AtmosphereSkyViewLUT(device);
    const skyTexture = await this.skyView.generate(texture, 256, 128);
    const skySamples = await this.skyView.readback();
    let positiveSkyPixels = 0;
    for (let pixel = 0; pixel < 256 * 128; pixel += 1) {
      const offset = pixel * 4;
      if (skySamples[offset + 3] !== 0x3c00) {
        throw new Error("Sky view LUT alpha channel did not preserve its opaque sentinel.");
      }
      const channels = [
        halfToFloat(skySamples[offset]),
        halfToFloat(skySamples[offset + 1]),
        halfToFloat(skySamples[offset + 2])
      ];
      if (channels.some((value) => !Number.isFinite(value) || value < 0)) {
        throw new Error("Sky view LUT produced invalid radiance.");
      }
      if (channels.some((value) => value > 1e-6)) positiveSkyPixels += 1;
    }
    if (positiveSkyPixels === 0) throw new Error("Sky view LUT produced no sky radiance.");

    this.backgroundTexture = new DataTexture(skySamples, 256, 128, RGBAFormat, HalfFloatType);
    this.backgroundTexture.mapping = EquirectangularReflectionMapping;
    this.backgroundTexture.minFilter = LinearFilter;
    this.backgroundTexture.magFilter = LinearFilter;
    this.backgroundTexture.wrapS = RepeatWrapping;
    this.backgroundTexture.wrapT = ClampToEdgeWrapping;
    this.backgroundTexture.generateMipmaps = false;
    this.backgroundTexture.needsUpdate = true;

    engine.atmosphereTransmittanceLUT = texture;
    engine.atmosphereSkyViewLUT = skyTexture;
    engine.atmosphereBackgroundTexture = this.backgroundTexture;
    engine.atmosphereValidation = Object.freeze({
      passed: true,
      transmittanceWidth: 64,
      transmittanceHeight: 16,
      skyWidth: 256,
      skyHeight: 128,
      transmittedChannels: nonZeroTransmission,
      positiveSkyPixels
    });
  }

  dispose({ engine }) {
    this.backgroundTexture?.dispose();
    this.backgroundTexture = null;
    this.skyView?.dispose();
    this.skyView = null;
    this.lut?.dispose();
    this.lut = null;
    engine.atmosphereSkyViewLUT = null;
    engine.atmosphereBackgroundTexture = null;
    engine.atmosphereTransmittanceLUT = null;
    engine.atmosphereValidation = null;
  }
}