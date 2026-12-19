import test from "node:test";
import assert from "node:assert/strict";
import { Texture } from "three/webgpu";
import { createPhysicalMaterialConfig } from "../src/graphics/Materials/PhysicalMaterialConfig.js";
import { createLayeredPhysicalMaterial } from "../src/graphics/Materials/createLayeredPhysicalMaterial.js";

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
  assert.deepEqual(config.sss.sigmaA, [0.001, 0.004, 0.01]);
  assert.deepEqual(config.sss.sigmaS, [2, 1.5, 1]);
  assert.equal(config.sss.anisotropy, 0.8);
  assert.equal(config.sss.thickness, 1);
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


test("layered material factory uses the existing physical node BRDF path", () => {
  const material = createLayeredPhysicalMaterial({
    metalness: 0.35,
    roughness: 0.22,
    clearcoat: 0.8,
    sheen: 0.1,
    anisotropy: 0.4,
    iridescence: 0.3,
    transmission: 0.2,
    thickness: 0.5
  });
  assert.equal(material.type, "MeshPhysicalNodeMaterial");
  assert.equal(material.userData.ggePhysicalMaterial.model, "three-r187-energy-aware-physical-node-material");
  assert.equal(material.userData.ggePhysicalMaterial.layeredLobes.clearcoat, true);
  assert.equal(material.userData.ggePhysicalMaterial.layeredLobes.anisotropy, true);
  material.dispose();
});

test("layered material factory exposes SSS only as the explicitly labelled r187 approximation", () => {
  const material = createLayeredPhysicalMaterial({
    color: [0.8, 0.55, 0.4],
    sss: { color: [1, 0.3, 0.2], scale: 6 }
  });
  assert.equal(material.type, "MeshSSSNodeMaterial");
  assert.equal(material.userData.ggeSSSMode, "raster-preview-direct-translucency-with-path-traced-random-walk-bssrdf");
  assert.deepEqual(material.userData.ggePathTracingMaterial.sigmaA, [0.001, 0.004, 0.01]);
  assert.deepEqual(material.userData.ggePathTracingMaterial.sigmaS, [2, 1.5, 1]);
  assert.equal(material.userData.ggePathTracingMaterial.subsurface, true);
  assert.equal(material.userData.ggePathTracingMaterial.anisotropy, 0.8);
  assert.equal(material.userData.ggePhysicalMaterial.layeredLobes.subsurfaceApproximation, true);
  assert.ok(material.thicknessColorNode);
  material.dispose();
});


test("POM materials share one parallax UV across all surface layers and microdetail maps", () => {
  const maps = {
    height: new Texture(),
    albedo: new Texture(),
    normal: new Texture(),
    roughness: new Texture(),
    metalness: new Texture(),
    clearcoat: new Texture(),
    clearcoatRoughness: new Texture(),
    clearcoatNormal: new Texture(),
    sheenColor: new Texture(),
    sheenRoughness: new Texture(),
    iridescence: new Texture(),
    iridescenceThickness: new Texture(),
    transmission: new Texture(),
    thickness: new Texture(),
    microColor: new Texture(),
    microRoughness: new Texture()
  };
  const material = createLayeredPhysicalMaterial({
    color: [0.8, 0.7, 0.6],
    roughness: 0.5,
    metalness: 0.2,
    clearcoat: 0.8,
    clearcoatRoughness: 0.15,
    sheen: 0.25,
    iridescence: 0.4,
    transmission: 0.1,
    thickness: 0.6,
    maps,
    parallax: { heightScale: 0.035, minLayers: 8, maxLayers: 40 },
    microDetail: { uvScale: 12, colorStrength: 0.18, roughnessStrength: 0.3 }
  });
  assert.equal(material.type, "MeshPhysicalNodeMaterial");
  assert.ok(material.colorNode);
  assert.ok(material.normalNode);
  assert.ok(material.roughnessNode);
  assert.ok(material.metalnessNode);
  assert.ok(material.clearcoatNode);
  assert.ok(material.clearcoatRoughnessNode);
  assert.ok(material.clearcoatNormalNode);
  assert.ok(material.sheenNode);
  assert.ok(material.sheenRoughnessNode);
  assert.ok(material.iridescenceNode);
  assert.ok(material.iridescenceThicknessNode);
  assert.ok(material.transmissionNode);
  assert.ok(material.thicknessNode);
  assert.deepEqual(material.userData.ggeParallaxOcclusion, {
    mode: "view-dependent-uv-ray-march",
    maxLayers: 40,
    minLayers: 8,
    heightScale: 0.035,
    shadowLayers: 16,
    shadowBias: 0.002,
    shadowStrength: 1,
    sharedUVForMaps: true,
    heightfieldSelfShadow: true,
    areaLightShadowApproximation: "center-direction",
    geometricSilhouette: false,
    meshShadowMapsRemainEnabled: true
  });
  assert.deepEqual(material.userData.ggePhysicalMaterial.maps, Object.keys(maps));
  assert.equal(material.userData.ggePhysicalMaterial.microDetail, true);
  material.dispose();
});

test("physical material supports standard maps without requiring POM", () => {
  const albedo = new Texture();
  const normal = new Texture();
  const roughness = new Texture();
  const material = createLayeredPhysicalMaterial({
    maps: { albedo, normal, roughness }
  });
  assert.strictEqual(material.map, albedo);
  assert.strictEqual(material.normalMap, normal);
  assert.strictEqual(material.roughnessMap, roughness);
  assert.equal(material.userData.ggeParallaxOcclusion, undefined);
  material.dispose();
});

test("POM and microdetail configurations reject missing maps and invalid parameters", () => {
  const height = new Texture();
  const albedo = new Texture();
  assert.throws(() => createLayeredPhysicalMaterial({
    parallax: {},
    maps: { height }
  }), /at least one aligned/);
  assert.throws(() => createLayeredPhysicalMaterial({
    parallax: {},
    maps: { albedo }
  }), /maps.height/);
  assert.throws(() => createLayeredPhysicalMaterial({
    parallax: { maxLayers: 80 },
    maps: { height, albedo }
  }), /layer range/);
  assert.throws(() => createLayeredPhysicalMaterial({
    maps: { albedo },
    microDetail: { colorStrength: 2 }
  }), /colorStrength/);
  assert.throws(() => createLayeredPhysicalMaterial({
    maps: { height }
  }), /only accepted/);
  assert.throws(() => createLayeredPhysicalMaterial({
    maps: { albedo: {} }
  }), /Three.js Texture/);
});

test("physical material validates random-walk absorption, scattering and phase anisotropy", () => {
  assert.throws(() => createPhysicalMaterialConfig({ sss: { sigmaA: [-1, 0, 0] } }), /coefficients/);
  assert.throws(() => createPhysicalMaterialConfig({ sss: { sigmaS: [1, Infinity, 1] } }), /coefficients/);
  assert.throws(() => createPhysicalMaterialConfig({ sss: { anisotropy: 1 } }), /phase anisotropy/);
  assert.throws(() => createPhysicalMaterialConfig({ sss: { sigmaS: [0, 0, 0] } }), /positive scattering coefficient/);
});
