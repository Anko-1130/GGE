import test from "node:test";
import assert from "node:assert/strict";
import { createPhysicalMaterialConfig } from "../src/graphics/Materials/PhysicalMaterialConfig.js";

test("physical material config defaults to an energy-aware dielectric base", () => {
  const config = createPhysicalMaterialConfig();
  assert.equal(config.metalness, 0);
  assert.equal(config.roughness, 0.4);
  assert.equal(config.ior, 1.5);
  assert.equal(config.clearcoat, 0);
  assert.equal(config.sheen, 0);
  assert.equal(config.anisotropy, 0);
  assert.equal(config.transmission, 0);
  assert.equal(config.sss, null);
  assert.ok(Object.isFrozen(config));
  assert.ok(Object.isFrozen(config.color));
});

test("physical material config validates and preserves layered BRDF parameters", () => {
  const config = createPhysicalMaterialConfig({
    metalness: 0.2,
    roughness: 0.28,
    clearcoat: 0.8,
    clearcoatRoughness: 0.12,
    sheen: 0.25,
    sheenColor: [0.9, 0.8, 0.7],
    anisotropy: 0.6,
    anisotropyRotation: 0.4,
    iridescence: 0.5,
    iridescenceThicknessMinimum: 120,
    iridescenceThicknessMaximum: 620,
    transmission: 0.3,
    thickness: 0.7,
    attenuationColor: [0.8, 0.9, 1],
    attenuationDistance: 2.5,
    dispersion: 0.2
  });
  assert.equal(config.clearcoat, 0.8);
  assert.equal(config.sheen, 0.25);
  assert.equal(config.anisotropy, 0.6);
  assert.equal(config.iridescenceThicknessMaximum, 620);
  assert.equal(config.transmission, 0.3);
  assert.equal(config.thickness, 0.7);
  assert.equal(config.attenuationDistance, 2.5);
  assert.equal(config.dispersion, 0.2);
});

test("physical material config labels the r187 SSS approximation separately from full transport", () => {
  const config = createPhysicalMaterialConfig({
    sss: {
      color: [1, 0.35, 0.22],
      distortion: 0.12,
      ambient: 0.01,
      attenuation: 0.15,
      power: 2.4,
      scale: 8
    }
  });
  assert.ok(Object.isFrozen(config.sss));
  assert.deepEqual(config.sss.color, [1, 0.35, 0.22]);
  assert.equal(config.sss.power, 2.4);
  assert.throws(() => createPhysicalMaterialConfig({ metalness: 0.01, sss: {} }), /dielectric/);
});

test("physical material config rejects invalid layer energies and optical parameters", () => {
  assert.throws(() => createPhysicalMaterialConfig({ roughness: -0.1 }), /Roughness/);
  assert.throws(() => createPhysicalMaterialConfig({ ior: 0.9 }), /Index of refraction/);
  assert.throws(() => createPhysicalMaterialConfig({ clearcoat: 1.1 }), /Clearcoat/);
  assert.throws(() => createPhysicalMaterialConfig({ sheenColor: [1, 1] }), /three-channel/);
  assert.throws(() => createPhysicalMaterialConfig({ attenuationDistance: 0 }), /Attenuation distance/);
  assert.throws(() => createPhysicalMaterialConfig({
    iridescenceThicknessMinimum: 500,
    iridescenceThicknessMaximum: 100
  }), /Maximum iridescence thickness/);
  assert.throws(() => createPhysicalMaterialConfig({ anisotropyRotation: NaN }), /rotation/);
});
