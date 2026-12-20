import test from "node:test";
import assert from "node:assert/strict";
import {
  ATMOSPHERE_FULLSCREEN_VERTEX,
  ATMOSPHERE_TRANSMITTANCE_FRAGMENT,
  ATMOSPHERE_MULTI_SCATTERING_FRAGMENT,
  ATMOSPHERE_SKY_VIEW_FRAGMENT
} from "../src/graphics/WebGL/AtmosphereGLSLShaders.js";
import {
  WEBGL_ATMOSPHERE_QUALITY,
  validateWebGLAtmosphereQuality
} from "../src/graphics/WebGL/WebGLAtmospherePipeline.js";

test("WebGL atmosphere keeps the reference RGBA16F LUT dimensions and integration budgets", () => {
  const quality = validateWebGLAtmosphereQuality();
  assert.deepEqual(quality.transmittance, {
    width: 512,
    height: 128,
    integrationSteps: 96
  });
  assert.deepEqual(quality.multipleScattering, {
    width: 128,
    height: 64,
    directionSamples: 48,
    pathSteps: 12
  });
  assert.deepEqual(quality.skyView, {
    width: 1536,
    height: 768,
    integrationSteps: 96
  });
  assert.equal(Object.isFrozen(quality), true);
});

test("WebGL atmosphere rejects LUT sizes above the actual WebGL texture limit", () => {
  assert.throws(
    () => validateWebGLAtmosphereQuality(WEBGL_ATMOSPHERE_QUALITY, 1024),
    /WebGL texture limit/
  );
  assert.throws(
    () => validateWebGLAtmosphereQuality({
      skyView: { width: 8, height: 768 }
    }),
    /below their supported minimum/
  );
});

test("WebGL atmosphere uses independent GLSL fragment programs for all three stages", () => {
  for (const source of [
    ATMOSPHERE_FULLSCREEN_VERTEX,
    ATMOSPHERE_TRANSMITTANCE_FRAGMENT,
    ATMOSPHERE_MULTI_SCATTERING_FRAGMENT,
    ATMOSPHERE_SKY_VIEW_FRAGMENT
  ]) {
    assert.doesNotMatch(source, /^#version/m);
  }
  assert.match(ATMOSPHERE_TRANSMITTANCE_FRAGMENT, /opticalDepthOzone/);
  assert.match(ATMOSPHERE_TRANSMITTANCE_FRAGMENT, /uIntegrationSteps/);
  assert.match(ATMOSPHERE_MULTI_SCATTERING_FRAGMENT, /uDirectionSamples/);
  assert.match(ATMOSPHERE_MULTI_SCATTERING_FRAGMENT, /GOLDEN_ANGLE/);
  assert.match(ATMOSPHERE_SKY_VIEW_FRAGMENT, /multipleScattering/);
  assert.match(ATMOSPHERE_SKY_VIEW_FRAGMENT, /uStarIntensity/);
  assert.match(ATMOSPHERE_SKY_VIEW_FRAGMENT, /uAuroraIntensity/);
  assert.match(ATMOSPHERE_SKY_VIEW_FRAGMENT, /uMoonPhase/);
  assert.match(ATMOSPHERE_SKY_VIEW_FRAGMENT, /uTimeSeconds/);
});

test("WebGL atmosphere exposes exact environment texture output rather than readback buffers", () => {
  const source = ATMOSPHERE_SKY_VIEW_FRAGMENT;
  assert.match(source, /fragColor = vec4\(clamp\(radiance/);
  assert.match(source, /vec3\(65000\.0\)/);
  assert.match(source, /uSolarSpectrum/);
  assert.match(source, /uOzoneAbsorption/);
});
