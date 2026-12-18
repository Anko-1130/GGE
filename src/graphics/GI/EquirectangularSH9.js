import { SphericalHarmonics9 } from "./SphericalHarmonics9.js";

const PI = Math.PI;
const TWO_PI = Math.PI * 2;
const SH = Object.freeze({
  l0: 0.28209479177387814,
  l1: 0.4886025119029199,
  l2a: 1.0925484305920792,
  l2b: 0.31539156525252005,
  l2c: 0.5462742152960396
});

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
 * Projects linear-radiance equirectangular data into real SH9 coefficients.
 * Exact row solid angles are used. The per-texel hot loop avoids temporary
 * arrays and objects because this runs on large HDR environments at startup.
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
  const expectedLength = width * height * channels;
  if (!Number.isSafeInteger(expectedLength) || data.length !== expectedLength) {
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
  const coefficients = sh.coefficients;
  const deltaAzimuth = TWO_PI / width;
  const decode = encoding === "float16" ? halfFloatToFloat : (value) => value;
  const c = SH;

  for (let y = 0; y < height; y += 1) {
    const theta0 = PI * y / height;
    const theta1 = PI * (y + 1) / height;
    const polar = PI * (y + 0.5) / height;
    const sinPolar = Math.sin(polar);
    const cosPolar = Math.cos(polar);
    const solidAngle = deltaAzimuth * (Math.cos(theta0) - Math.cos(theta1));

    for (let x = 0; x < width; x += 1) {
      const azimuth = ((x + 0.5) / width - 0.5) * TWO_PI;
      const directionX = sinPolar * Math.cos(azimuth);
      const directionY = cosPolar;
      const directionZ = sinPolar * Math.sin(azimuth);
      const offset = (y * width + x) * channels;
      const red = decode(data[offset]);
      const green = decode(data[offset + 1]);
      const blue = decode(data[offset + 2]);

      if (!Number.isFinite(red) || !Number.isFinite(green) || !Number.isFinite(blue) ||
          red < 0 || green < 0 || blue < 0) {
        throw new RangeError(`Invalid linear radiance at equirectangular texel (${x}, ${y}).`);
      }

      const b0 = c.l0 * solidAngle;
      const b1 = c.l1 * directionY * solidAngle;
      const b2 = c.l1 * directionZ * solidAngle;
      const b3 = c.l1 * directionX * solidAngle;
      const b4 = c.l2a * directionX * directionY * solidAngle;
      const b5 = c.l2a * directionY * directionZ * solidAngle;
      const b6 = c.l2b * (3 * directionZ * directionZ - 1) * solidAngle;
      const b7 = c.l2a * directionX * directionZ * solidAngle;
      const b8 = c.l2c * (directionX * directionX - directionY * directionY) * solidAngle;

      coefficients[0] += red * b0; coefficients[1] += green * b0; coefficients[2] += blue * b0;
      coefficients[3] += red * b1; coefficients[4] += green * b1; coefficients[5] += blue * b1;
      coefficients[6] += red * b2; coefficients[7] += green * b2; coefficients[8] += blue * b2;
      coefficients[9] += red * b3; coefficients[10] += green * b3; coefficients[11] += blue * b3;
      coefficients[12] += red * b4; coefficients[13] += green * b4; coefficients[14] += blue * b4;
      coefficients[15] += red * b5; coefficients[16] += green * b5; coefficients[17] += blue * b5;
      coefficients[18] += red * b6; coefficients[19] += green * b6; coefficients[20] += blue * b6;
      coefficients[21] += red * b7; coefficients[22] += green * b7; coefficients[23] += blue * b7;
      coefficients[24] += red * b8; coefficients[25] += green * b8; coefficients[26] += blue * b8;
      sh.totalWeight += solidAngle;
    }
  }
  return sh;
}
