function smooth(value) {
  return value * value * (3 - 2 * value);
}

function interpolate(a, b, weight) {
  return a + (b - a) * weight;
}

function latticeHash(x, z, seed) {
  let value = Math.imul(x, 0x1f123bb5) ^ Math.imul(z, 0x5f356495) ^ Math.imul(seed, 0x2c1b3c6d);
  value = Math.imul(value ^ (value >>> 15), 0x2c1b3c6d);
  value = Math.imul(value ^ (value >>> 12), 0x297a2d39);
  value ^= value >>> 15;
  return (value >>> 0) / 0xffffffff * 2 - 1;
}

function valueNoise(x, z, seed) {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const x1 = x0 + 1;
  const z1 = z0 + 1;
  const tx = smooth(x - x0);
  const tz = smooth(z - z0);
  const a = interpolate(latticeHash(x0, z0, seed), latticeHash(x1, z0, seed), tx);
  const b = interpolate(latticeHash(x0, z1, seed), latticeHash(x1, z1, seed), tx);
  return interpolate(a, b, tz);
}

export function createTerrainHeightSampler({
  seed = 1337,
  amplitude = 32,
  baseFrequency = 0.006,
  octaves = 5,
  lacunarity = 2,
  persistence = 0.5,
  ridgeMix = 0.15,
  heightOffset = 0
} = {}) {
  if (!Number.isSafeInteger(seed)) throw new RangeError("Terrain seed must be a safe integer.");
  if (!Number.isFinite(amplitude) || amplitude < 0) throw new RangeError("Terrain amplitude must be finite and non-negative.");
  if (!Number.isFinite(baseFrequency) || baseFrequency <= 0) throw new RangeError("Terrain baseFrequency must be finite and positive.");
  if (!Number.isInteger(octaves) || octaves < 1 || octaves > 12) throw new RangeError("Terrain octaves must be from 1 to 12.");
  if (!Number.isFinite(lacunarity) || lacunarity <= 1) throw new RangeError("Terrain lacunarity must be greater than 1.");
  if (!Number.isFinite(persistence) || persistence <= 0 || persistence > 1) throw new RangeError("Terrain persistence must be in (0, 1].");
  if (!Number.isFinite(ridgeMix) || ridgeMix < 0 || ridgeMix > 1) throw new RangeError("Terrain ridgeMix must be in [0, 1].");
  if (!Number.isFinite(heightOffset)) throw new RangeError("Terrain heightOffset must be finite.");

  const sampler = (worldX, worldZ) => {
    if (!Number.isFinite(worldX) || !Number.isFinite(worldZ)) {
      throw new TypeError("Terrain sample coordinates must be finite.");
    }
    let frequency = baseFrequency;
    let octaveAmplitude = 1;
    let total = 0;
    let weight = 0;
    for (let octave = 0; octave < octaves; octave += 1) {
      const noise = valueNoise(worldX * frequency, worldZ * frequency, seed + octave * 1013);
      const ridge = 1 - Math.abs(noise) * 2;
      const signal = interpolate(noise, ridge, ridgeMix);
      total += signal * octaveAmplitude;
      weight += octaveAmplitude;
      frequency *= lacunarity;
      octaveAmplitude *= persistence;
    }
    return heightOffset + amplitude * (total / weight);
  };

  Object.defineProperty(sampler, "parameters", {
    value: Object.freeze({
      seed, amplitude, baseFrequency, octaves, lacunarity,
      persistence, ridgeMix, heightOffset
    }),
    enumerable: true
  });
  return sampler;
}

export function sampleTerrainNormal(heightAt, worldX, worldZ, step = 0.5) {
  if (typeof heightAt !== "function") throw new TypeError("Terrain normal sampling requires a height function.");
  if (![worldX, worldZ, step].every(Number.isFinite) || step <= 0) {
    throw new RangeError("Terrain normal coordinates must be finite and step must be positive.");
  }
  const dx = (heightAt(worldX + step, worldZ) - heightAt(worldX - step, worldZ)) / (2 * step);
  const dz = (heightAt(worldX, worldZ + step) - heightAt(worldX, worldZ - step)) / (2 * step);
  const inverseLength = 1 / Math.hypot(dx, 1, dz);
  return [-dx * inverseLength, inverseLength, -dz * inverseLength];
}
