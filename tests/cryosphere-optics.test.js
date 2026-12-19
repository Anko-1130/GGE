import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateIceAbsorptionCoefficient,
  evaluateIceRefractiveIndex,
  evaluateDielectricFresnel,
  evaluateSnowSpectralReflectance,
  evaluateSnowACEScg,
  evaluateIceOpticalResponse,
  evaluateIceACEScg,
  evaluateAnisotropicGGXDistribution
} from "../src/graphics/Environment/CryosphereOptics.js";
import {
  createSnowMaterial,
  createIceMaterial
} from "../src/graphics/Materials/CryosphereMaterials.js";
import {
  createSnowCrystalGeometry,
  createIceCrystalGeometry
} from "../src/graphics/Materials/SnowCrystalGeometry.js";

test("snow grain radius and impurities change spectral albedo", () => {
  const cleanFine = evaluateSnowSpectralReflectance(550, { grainRadiusMm: 0.08, impurityPpm: 0 });
  const coarse = evaluateSnowSpectralReflectance(550, { grainRadiusMm: 1.5, impurityPpm: 0 });
  const dirty = evaluateSnowSpectralReflectance(550, { grainRadiusMm: 0.08, impurityPpm: 40 });
  assert.ok(cleanFine > coarse);
  assert.ok(cleanFine > dirty);
  assert.ok(evaluateSnowACEScg().every(Number.isFinite));
});

test("clear ice reproduces increasing long-wave absorption and dispersive IOR", () => {
  assert.ok(evaluateIceAbsorptionCoefficient(750) > evaluateIceAbsorptionCoefficient(450));
  assert.ok(evaluateIceRefractiveIndex(450) > evaluateIceRefractiveIndex(700));
  const blue = evaluateIceOpticalResponse(450, 0.5);
  const red = evaluateIceOpticalResponse(700, 0.5);
  assert.ok(blue.transmittance > red.transmittance);
  assert.ok(evaluateIceACEScg(0.4).every(Number.isFinite));
});

test("dielectric Fresnel and anisotropic GGX remain bounded and directional", () => {
  assert.ok(evaluateDielectricFresnel(0.2) > evaluateDielectricFresnel(1));
  const stretched = evaluateAnisotropicGGXDistribution([0.8, 0.1, 0.5], {
    alphaTangent: 0.08, alphaBitangent: 0.42
  });
  const reversed = evaluateAnisotropicGGXDistribution([0.1, 0.8, 0.5], {
    alphaTangent: 0.08, alphaBitangent: 0.42
  });
  assert.ok(Number.isFinite(stretched) && stretched >= 0);
  assert.notEqual(stretched, reversed);
  assert.equal(evaluateAnisotropicGGXDistribution([0, 0, -1]), 0);
});

test("snow and ice material factories connect spectra to the physical material path", () => {
  const snow = createSnowMaterial({ grainRadiusMm: 0.12, impurityPpm: 0.1 });
  assert.equal(snow.userData.ggeCryosphere.type, "snow");
  assert.equal(snow.userData.ggePathTracingMaterial.subsurface, true);
  assert.equal(snow.userData.ggePathTracingMaterial.sigmaS.length, 3);
  const ice = createIceMaterial({ thicknessMeters: 0.4 });
  assert.equal(ice.userData.ggeCryosphere.type, "ice");
  assert.equal(ice.userData.ggePhysicalMaterial.layeredLobes.clearcoat, true);
  assert.equal(ice.transmission, 0.96);
  snow.dispose();
  ice.dispose();
});

test("procedural snow and ice crystal geometry preserves sixfold structure", () => {
  const snowflake = createSnowCrystalGeometry({ radius: 0.8, thickness: 0.04 });
  assert.equal(snowflake.userData.ggeCrystal.arms, 6);
  assert.ok(snowflake.boundingSphere.radius > 0);
  const prism = createIceCrystalGeometry({ radius: 0.25, height: 1.5 });
  assert.equal(prism.userData.ggeCrystal.sides, 6);
  assert.ok(prism.boundingBox.max.y > prism.boundingBox.min.y);
  snowflake.dispose();
  prism.dispose();
});
