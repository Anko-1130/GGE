import { AtmosphereTransmittanceLUT } from "./AtmosphereTransmittanceLUT.js";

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

    engine.atmosphereTransmittanceLUT = texture;
    engine.atmosphereValidation = Object.freeze({
      passed: true,
      width: 64,
      height: 16,
      channelsChecked: samples.length,
      transmittedChannels: nonZeroTransmission
    });
  }

  dispose({ engine }) {
    this.lut?.dispose();
    this.lut = null;
    engine.atmosphereTransmittanceLUT = null;
    engine.atmosphereValidation = null;
  }
}