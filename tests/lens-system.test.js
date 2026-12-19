import test from "node:test";
import assert from "node:assert/strict";
import {
  createLensSystem,
  createLensGhostLUT,
  evaluateFresnelReflectance,
  evaluateLensRefractiveIndex,
  evaluateLensSurfaceNormal,
  evaluateLensSurfaceSag,
  refractOpticalRay,
  traceLensGhostRay
} from "../src/graphics/Optics/LensSystem.js";

function doublet() {
  return createLensSystem({
    sensorWidthMm: 36,
    sensorHeightMm: 24,
    focalLengthMm: 50,
    backDistanceMm: 8,
    lutResolution: 8,
    surfaces: [
      {
        vertexZ: 0,
        curvatureRadius: 35,
        apertureRadius: 18,
        iorBefore: 1,
        iorAfter: 1.52,
        abbeBefore: 60,
        abbeAfter: 58,
        coatingReflectance: 0.002,
        absorptionPerMm: [0.001, 0.001, 0.001]
      },
      {
        vertexZ: 6,
        curvatureRadius: -35,
        apertureRadius: 18,
        iorBefore: 1.52,
        iorAfter: 1,
        abbeBefore: 58,
        abbeAfter: 60,
        coatingReflectance: 0.002,
        absorptionPerMm: [0.001, 0.001, 0.001]
      }
    ]
  });
}

test("Cauchy dispersion returns the prescribed D-line refractive index and separates wavelengths", () => {
  const lens = doublet();
  const glass = lens.surfaces[0];
  const dLine = evaluateLensRefractiveIndex(glass, 587.56, "after");
  const red = evaluateLensRefractiveIndex(glass, 650, "after");
  const blue = evaluateLensRefractiveIndex(glass, 450, "after");
  assert.ok(Math.abs(dLine - 1.52) < 1e-6);
  assert.ok(blue > dLine);
  assert.ok(dLine > red);
  assert.equal(evaluateLensRefractiveIndex(glass, 550, "before"), 1.000277);
});

test("aspheric optical surface sag and normals are finite and aperture bounded", () => {
  const lens = doublet();
  const surface = lens.surfaces[0];
  assert.equal(evaluateLensSurfaceSag(surface, 0, 0), 0);
  assert.ok(evaluateLensSurfaceSag(surface, 5, 0) > 0);
  const normal = evaluateLensSurfaceNormal(surface, 5, 0);
  assert.ok(normal[0] < 0);
  assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-8);
  assert.equal(evaluateLensSurfaceSag(surface, 20, 0), null);
  assert.equal(evaluateLensSurfaceNormal(surface, 20, 0), null);
});

test("Fresnel dielectric reflection, refraction and total internal reflection are energy bounded", () => {
  const normalIncidence = evaluateFresnelReflectance(1, 1, 1.5);
  assert.ok(Math.abs(normalIncidence - 0.04) < 1e-8);
  const transmitted = refractOpticalRay([0, 0, -1], [0, 0, 1], 1, 1.5);
  assert.equal(transmitted.totalInternalReflection, false);
  assert.ok(Math.abs(transmitted.direction[2] + 1) < 1e-8);
  assert.ok(transmitted.reflectance >= 0 && transmitted.reflectance <= 1);
  const reflected = refractOpticalRay([0.9, 0, Math.sqrt(1 - 0.9 ** 2)], [0, 0, -1], 1.5, 1);
  assert.equal(reflected.totalInternalReflection, true);
  assert.ok(Math.abs(Math.hypot(...reflected.direction) - 1) < 1e-8);
});

test("two-surface lens prescription traces wavelength-dependent internal-reflection ghosts", () => {
  const lens = doublet();
  const green = traceLensGhostRay(lens, [0.5, 0.5], 0, 550, {
    horizontalFovRadians: 0.7,
    verticalFovRadians: 0.5
  });
  const blue = traceLensGhostRay(lens, [0.5, 0.5], 0, 450, {
    horizontalFovRadians: 0.7,
    verticalFovRadians: 0.5
  });
  assert.ok(green);
  assert.ok(blue);
  assert.ok(green.energy > 0 && green.energy < 1);
  assert.ok(blue.energy > 0 && blue.energy < 1);
  assert.deepEqual(green.uv, [0.5, 0.5]);
});

test("lens ghost LUT contains three normalized wavelength-specific 3D mappings", () => {
  const lens = doublet();
  const lut = createLensGhostLUT(lens, {
    horizontalFovRadians: 0.7,
    verticalFovRadians: 0.5
  });
  assert.equal(lut.width, 8);
  assert.equal(lut.height, 8);
  assert.equal(lut.depth, 1);
  assert.equal(lut.channelData.length, 3);
  for (const channel of lut.channelData) {
    assert.equal(channel.length, 8 * 8 * 4);
    assert.ok(channel.every(Number.isFinite));
    assert.ok(channel.some((value, index) => index % 4 === 2 && value > 0));
  }
});

test("lens system rejects intersecting surface order and invalid prescriptions", () => {
  assert.throws(() => createLensSystem({ surfaces: [] }), /between 2 and 16/);
  assert.throws(() => createLensSystem({
    surfaces: [
      { vertexZ: 2, apertureRadius: 10 },
      { vertexZ: 1, apertureRadius: 10 }
    ]
  }), /strictly increasing/);
  assert.throws(() => createLensSystem({
    surfaces: [
      { vertexZ: 0, apertureRadius: 10, iorBefore: 1, iorAfter: 1.5 },
      { vertexZ: 1, apertureRadius: 10, iorBefore: 1.4, iorAfter: 1 }
    ]
  }), /between surfaces/);
});
