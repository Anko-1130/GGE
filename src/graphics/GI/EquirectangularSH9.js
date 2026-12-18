import { SphericalHarmonics9 } from "./SphericalHarmonics9.js";

const PI = Math.PI;
const TWO_PI = Math.PI * 2;

export function halfFloatToFloat(value) {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError("Half-float input must be an unsigned 16-bit integer.");
  }

  const sign = (value & 0x8000) ? -1 : 1;
  const exponent = (value >>> 10) & 0x1f;
  const mantissa = value & 0x03ff;

  if (exponent === 0) return sign * mantissa * 2 ** -24;
  if (exponent === 0x1f) return mantissa === 0 ? sign * Infinity : NaN;
  return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15);
}

/**
 * Projects a linear-radiance equirectangular map into real SH9 coefficients.
 * Each texel is weighted by its exact latitudinal solid angle, so this
 * produces spherical integrals rather than an unweighted image average.
 */
export function projectEquirectangularToSH9(
  data,
  width,
  height,
  { channels = 4, encoding = "float32" } = {}
) {
  if (!(data instanceof Float32Array || data instanceof Float64Array || data instanceof Uint16Array)) {
    throw new TypeError("Equirectangular radiance must be a float typed array.");
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 4 || height < 2) {
    throw new RangeError("Equirectangular dimensions must be integers of at least 4x2.");
  }
  if (!Number.isInteger(channels) || channels < 3 || channels > 4) {
    throw new RangeError("Equirectangular channel count must be 3 or 4.");
  }
  if (data.length !== width * height * channels) {
    throw new RangeError("Equirectangular data length does not match its dimensions.");
  }
  if (encoding !== "float32" && encoding !== "float16") {
    throw new RangeError("Equirectangular encoding must be float32 or float16.");
  }
  if (encoding === "float16" && !(data instanceof Uint16Array)) {
    throw new TypeError("float16 encoding requires Uint16Array storage.");
  }
  if (encoding === "float32" && data instanceof Uint16Array) {
    throw new TypeError("Uint16Array storage requires float16 encoding.");
  }

  const sh = new SphericalHarmonics9();
  const deltaAzimuth = TWO_PI / width;

  for (let y = 0; y < height; y += 1) {
    const theta0 = PI * y / height;
    const theta1 = PI * (y + 1) / height;
    const polar = PI * (y + 0.5) / height;
    const sinPolar = Math.sin(polar);
    const cosPolar = Math.cos(polar);
    const solidAngle = deltaAzimuth * (Math.cos(theta0) - Math.cos(theta1));

    for (let x = 0; x < width; x += 1) {
      const azimuth = ((x + 0.5) / width - 0.5) * TWO_PI;
      const offset = (y * width + x) * channels;
      const decode = encoding === "float16" ? halfFloatToFloat : (value) => value;
      const radiance = [
        decode(data[offset]),
        decode(data[offset + 1]),
        decode(data[offset + 2])
      ];

      if (radiance.some((value) => !Number.isFinite(value) || value < 0)) {
        throw new RangeError(`Invalid linear radiance at equirectangular texel (${x}, ${y}).`);
      }

      const direction = [
        sinPolar * Math.cos(azimuth),
        cosPolar,
        sinPolar * Math.sin(azimuth)
      ];
      sh.addSample(direction, radiance, solidAngle);
    }
  }

  return sh;
}
