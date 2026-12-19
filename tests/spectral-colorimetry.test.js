import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateCIE1931ColorMatchingFunctions,
  planckSpectralRadiance,
  integrateSpectrumToXYZ,
  spectralReflectanceToACEScg,
  blackbodyToACEScg,
  evaluateRayleighScattering,
  createRayleighRGB
} from "../src/graphics/Color/SpectralColorimetry.js";

test("CIE 1931 matching functions reproduce the photopic green peak", () => {
  const green = evaluateCIE1931ColorMatchingFunctions(555);
  const blue = evaluateCIE1931ColorMatchingFunctions(450);
  assert.ok(green[1] > 0.9);
  assert.ok(green[1] > blue[1]);
  assert.ok(blue[2] > green[2]);
  assert.throws(() => evaluateCIE1931ColorMatchingFunctions(350), /Wavelength/);
});

test("Planck radiance shifts toward blue at higher temperature", () => {
  const cool = planckSpectralRadiance(450, 3000) / planckSpectralRadiance(650, 3000);
  const hot = planckSpectralRadiance(450, 9000) / planckSpectralRadiance(650, 9000);
  assert.ok(hot > cool);
  assert.ok(Number.isFinite(planckSpectralRadiance(550, 6500)));
});

test("spectral integration normalizes Y and returns finite ACEScg values", () => {
  const xyz = integrateSpectrumToXYZ(() => 1);
  assert.ok(Math.abs(xyz[1] - 1) < 1e-8);
  const colour = spectralReflectanceToACEScg(() => 0.72);
  assert.equal(colour.length, 3);
  assert.ok(colour.every(Number.isFinite));
  assert.ok(blackbodyToACEScg(6500).every(Number.isFinite));
});

test("Rayleigh scattering increases toward shorter wavelengths", () => {
  assert.ok(evaluateRayleighScattering(450) > evaluateRayleighScattering(650));
  const rgb = createRayleighRGB();
  assert.equal(rgb.length, 3);
  assert.ok(rgb[2] > rgb[0]);
});
