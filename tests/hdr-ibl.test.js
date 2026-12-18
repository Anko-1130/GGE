import test from "node:test";
import assert from "node:assert/strict";
import { createHDRPipelineConfig, DEFAULT_HDR_PIPELINE_CONFIG } from "../src/graphics/PostProcessing/HDRPipelineConfig.js";
import { evaluateSoftKneeBloomContribution } from "../src/graphics/PostProcessing/HDRPipelineMath.js";
import { halfFloatToFloat, projectEquirectangularToSH9 } from "../src/graphics/GI/EquirectangularSH9.js";

test("HDR pipeline defaults to ACES-oriented exposure and selective HDR bloom", () => {
  const config = createHDRPipelineConfig();
  assert.equal(config.exposure, 1);
  assert.deepEqual(config.bloom, { enabled: true, strength: 0.42, radius: 0.48, threshold: 1.05, smoothWidth: 0.08, resolutionScale: 0.5 });
  assert.equal(DEFAULT_HDR_PIPELINE_CONFIG.bloom.enabled, true);
  assert.ok(Object.isFrozen(config));
  assert.ok(Object.isFrozen(config.bloom));
});

test("HDR pipeline config validates exposure and every bloom control", () => {
  assert.equal(createHDRPipelineConfig({ exposure: 1.4 }).exposure, 1.4);
  assert.equal(createHDRPipelineConfig({ bloom: { enabled: false } }).bloom.enabled, false);
  assert.equal(createHDRPipelineConfig({ bloom: { smoothWidth: 0.2 } }).bloom.smoothWidth, 0.2);
  assert.equal(createHDRPipelineConfig({ bloom: { resolutionScale: 0.25 } }).bloom.resolutionScale, 0.25);
  assert.throws(() => createHDRPipelineConfig({ exposure: 0 }), /HDR exposure/);
  assert.throws(() => createHDRPipelineConfig({ bloom: { strength: 9 } }), /Bloom strength/);
  assert.throws(() => createHDRPipelineConfig({ bloom: { radius: 1.1 } }), /Bloom radius/);
  assert.throws(() => createHDRPipelineConfig({ bloom: { threshold: -1 } }), /Bloom threshold/);
  assert.throws(() => createHDRPipelineConfig({ bloom: { smoothWidth: 0 } }), /Bloom smoothWidth/);
  assert.throws(() => createHDRPipelineConfig({ bloom: { resolutionScale: 0.05 } }), /Bloom resolutionScale/);
});

test("soft-knee bloom has no response below its knee and a continuous threshold", () => {
  const threshold = 1, knee = 0.2;
  assert.equal(evaluateSoftKneeBloomContribution(0.79, threshold, knee), 0);
  assert.ok(evaluateSoftKneeBloomContribution(0.8, threshold, knee) < 1e-12);
  const below = evaluateSoftKneeBloomContribution(0.999, threshold, knee);
  const at = evaluateSoftKneeBloomContribution(1, threshold, knee);
  const above = evaluateSoftKneeBloomContribution(1.001, threshold, knee);
  assert.ok(below > 0 && at > 0 && above > 0);
  assert.ok(Math.abs(above - at) < 0.002);
  assert.ok(evaluateSoftKneeBloomContribution(4, threshold, knee) > at);
  assert.ok(evaluateSoftKneeBloomContribution(0.01, 0, knee) <= 1);
});

test("soft-knee bloom rejects invalid inputs", () => {
  assert.throws(() => evaluateSoftKneeBloomContribution(-1, 1, 0.2), /non-negative/);
  assert.throws(() => evaluateSoftKneeBloomContribution(1, 1, 0), /positive/);
  assert.throws(() => evaluateSoftKneeBloomContribution(NaN, 1, 0.2), /non-negative/);
});

test("half-float decoding handles normal, subnormal and special values", () => {
  assert.equal(halfFloatToFloat(0x3c00), 1);
  assert.equal(halfFloatToFloat(0x3800), 0.5);
  assert.equal(halfFloatToFloat(0x0001), 2 ** -24);
  assert.equal(halfFloatToFloat(0xfc00), -Infinity);
  assert.ok(Number.isNaN(halfFloatToFloat(0x7e00)));
});

test("equirectangular SH9 projection preserves constant-environment irradiance", () => {
  const width = 128, height = 64, radiance = [0.8, 0.4, 0.2];
  const pixels = new Float32Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) pixels.set([...radiance, 1], index * 4);
  const sh = projectEquirectangularToSH9(pixels, width, height);
  const expectedL0 = Math.sqrt(4 * Math.PI);
  radiance.forEach((value, channel) => assert.ok(Math.abs(sh.coefficients[channel] - value * expectedL0) < 1e-3));
  for (let coefficient = 3; coefficient < 27; coefficient += 1) assert.ok(Math.abs(sh.coefficients[coefficient]) < 2e-3);
  const irradiance = sh.evaluateIrradiance([0, 1, 0]);
  radiance.forEach((value, channel) => assert.ok(Math.abs(irradiance[channel] - value * Math.PI) < 2e-3));
});

test("equirectangular SH9 projection preserves north-pole orientation", () => {
  const width = 128, height = 64, pixels = new Float32Array(width * height * 4);
  pixels.set([16, 16, 16, 1], (Math.floor(width / 2)) * 4);
  const sh = projectEquirectangularToSH9(pixels, width, height);
  assert.ok(sh.coefficients[3] > 0, "north-pole radiance must produce a positive Y first-order coefficient");
});

test("equirectangular SH9 projection decodes linear half-float HDR radiance", () => {
  const pixels = new Uint16Array(4 * 2 * 4);
  for (let index = 0; index < 8; index += 1) pixels.set([0x3c00, 0x3800, 0x3400, 0x3c00], index * 4);
  const sh = projectEquirectangularToSH9(pixels, 4, 2, { encoding: "float16" });
  assert.ok(sh.coefficients.every(Number.isFinite));
  assert.ok(sh.coefficients[0] > 0);
});

test("equirectangular SH9 projection rejects malformed dimensions and radiance", () => {
  assert.throws(() => projectEquirectangularToSH9(new Float32Array(12), 2, 2), /at least 4x2/);
  assert.throws(() => projectEquirectangularToSH9(new Float32Array(4), 4, 2), /data length/);
  const invalid = new Float32Array(4 * 2 * 4);
  invalid[0] = -1;
  assert.throws(() => projectEquirectangularToSH9(invalid, 4, 2), /Invalid linear radiance/);
});