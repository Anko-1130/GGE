import test from "node:test";
import assert from "node:assert/strict";
import { createWebGLPhysicalMaterial } from "../src/graphics/WebGL/WebGLPhysicalMaterial.js";

test("WebGL physical materials use the native Three.js GLSL PBR renderer path", () => {
  const material = createWebGLPhysicalMaterial({
    color: [0.7, 0.6, 0.5],
    metalness: 0.72,
    roughness: 0.2,
    ior: 1.52,
    clearcoat: 0.8,
    clearcoatRoughness: 0.12,
    sheen: 0.15,
    anisotropy: 0.3,
    iridescence: 0.2,
    iridescenceIOR: 1.3,
    iridescenceThicknessMinimum: 100,
    iridescenceThicknessMaximum: 400,
    transmission: 0.2,
    thickness: 0.8,
    attenuationColor: [0.9, 0.95, 1],
    attenuationDistance: 2,
    dispersion: 0.04
  });

  assert.equal(material.isMeshPhysicalMaterial, true);
  assert.equal(material.metalness, 0.72);
  assert.equal(material.roughness, 0.2);
  assert.equal(material.clearcoat, 0.8);
  assert.equal(material.transmission, 0.2);
  assert.equal(material.dispersion, 0.04);
  assert.equal(material.userData.ggeBackend, "webgl2");
  assert.equal(material.userData.ggePhysicalMaterial.nativeGLSL, true);
  assert.equal(material.userData.ggePhysicalMaterial.layers.iridescence, true);
  material.dispose();
});

test("WebGL physical materials never silently ignore unimplemented parallax paths", () => {
  assert.throws(
    () => createWebGLPhysicalMaterial({
      maps: { height: { isTexture: true } },
      parallax: { heightScale: 0.04 }
    }),
    /parallax occlusion mapping/
  );
});

test("WebGL physical materials reject unknown texture-map semantics", () => {
  assert.throws(
    () => createWebGLPhysicalMaterial({ maps: { microColor: { isTexture: true } } }),
    /cannot be silently ignored/
  );
});

test("WebGL physical materials retain subsurface transport data without claiming raster parity", () => {
  const material = createWebGLPhysicalMaterial({
    color: [0.9, 0.92, 1],
    sss: {
      sigmaA: [0.01, 0.02, 0.03],
      sigmaS: [1.5, 1.4, 1.3],
      anisotropy: 0.8,
      thickness: 0.12
    }
  });
  assert.equal(material.userData.ggePhysicalMaterial.subsurfaceProfile.rasterImplementation, "not-integrated");
  assert.deepEqual(material.userData.ggePhysicalMaterial.subsurfaceProfile.sigmaA, [0.01, 0.02, 0.03]);
  material.dispose();
});
