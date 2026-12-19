import test from "node:test";
import assert from "node:assert/strict";
import { createHDRPipelineConfig } from "../src/graphics/PostProcessing/HDRPipelineConfig.js";

test("HDR optics defaults preserve the current output behavior", () => {
  const config = createHDRPipelineConfig();
  assert.equal(config.target, "rec709");
  assert.equal(config.bloom.enabled, true);
  assert.equal(config.bloom.resolutionScale, 1, "default bloom must preserve full viewport pixel resolution");
  assert.equal(config.optics.dof.enabled, false);
  assert.equal(config.optics.airy.enabled, false);
  assert.equal(config.optics.lensFlare.enabled, false);
  assert.equal(config.optics.chromaticAberration.enabled, false);
});

test("HDR optics accepts a physical camera and enables ordered pre-ACES effects", () => {
  const config = createHDRPipelineConfig({
    optics: {
      camera: { focalLengthMm: 85, focusDistanceMeters: 3.5, fNumber: 1.8, apertureBlades: 11 },
      dof: { enabled: true, focalLengthRangeMeters: 0.65, bokehScale: 1.4 },
      airy: { enabled: true, wavelengthsNm: [630, 532, 465], maxRadiusPixels: 12 },
      lensFlare: { enabled: true, ghostSamples: 6, ghostTint: [0.9, 0.8, 1] },
      chromaticAberration: { enabled: true, strength: 0.004, scale: 1.2 }
    }
  });
  assert.equal(config.optics.camera.focalLengthMm, 85);
  assert.equal(config.optics.dof.enabled, true);
  assert.equal(config.optics.dof.focalLengthRangeMeters, 0.65);
  assert.equal(config.optics.airy.enabled, true);
  assert.deepEqual(config.optics.airy.wavelengthsNm, [630, 532, 465]);
  assert.equal(config.optics.lensFlare.ghostSamples, 6);
  assert.equal(config.optics.chromaticAberration.strength, 0.004);
  assert.ok(Object.isFrozen(config.optics.camera));
  assert.ok(Object.isFrozen(config.optics.airy.wavelengthsNm));
});

test("HDR optics rejects invalid camera and lens parameters", () => {
  assert.throws(() => createHDRPipelineConfig({ optics: { camera: { fNumber: 0 } } }), /Camera f-number/);
  assert.throws(() => createHDRPipelineConfig({ optics: { camera: { focusDistanceMeters: 0.01 } } }), /greater than focal length/);
  assert.throws(() => createHDRPipelineConfig({ optics: { airy: { wavelengthsNm: [650, 550] } } }), /red, green and blue/);
  assert.throws(() => createHDRPipelineConfig({ optics: { airy: { maxRadiusPixels: 2.5 } } }), /integer/);
  assert.throws(() => createHDRPipelineConfig({ optics: { lensFlare: { ghostSamples: 0 } } }), /ghostSamples/);
  assert.throws(() => createHDRPipelineConfig({ optics: { lensFlare: { ghostTint: [1, 1] } } }), /RGB triplet/);
  assert.throws(() => createHDRPipelineConfig({ optics: { chromaticAberration: { strength: 0.1 } } }), /aberration strength/);
});
