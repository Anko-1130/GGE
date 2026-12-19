import test from "node:test";
import assert from "node:assert/strict";
import { packPathTracingMaterials, PATH_MATERIAL_STRIDE_BYTES } from "../src/graphics/WebGPU/PathTracingMaterialLayout.js";

test("path tracing material records contain energy and random-walk BSSRDF parameters", () => {
  const packed = packPathTracingMaterials([{
    albedo: [0.8, 0.5, 0.3],
    roughness: 0.24,
    emission: [2, 1, 0.5],
    metalness: 0.1,
    sigmaA: [0.2, 0.4, 0.7],
    ior: 1.38,
    sigmaS: [3, 2, 1],
    anisotropy: 0.25,
    subsurface: true,
    thickness: 2.5
  }]);
  assert.equal(PATH_MATERIAL_STRIDE_BYTES, 96);
  assert.equal(packed.byteLength, PATH_MATERIAL_STRIDE_BYTES);
  assert.ok(Math.abs(packed[3] - 0.24) < 1e-6);
  assert.ok(Math.abs(packed[7] - 0.1) < 1e-6);
  assert.ok(Math.abs(packed[11] - 1.38) < 1e-6);
  assert.ok(Math.abs(packed[15] - 0.25) < 1e-6);
  assert.equal(packed[16], 1);
  assert.equal(packed[17], 2.5);
  const layers = new Uint32Array(packed.buffer);
  assert.deepEqual([...layers.slice(20, 24)], [0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff]);
});

test("path tracing material records validate physical coefficients", () => {
  assert.throws(() => packPathTracingMaterials([]), /at least one/);
  assert.throws(() => packPathTracingMaterials([{ roughness: 0 }]), /roughness/);
  assert.throws(() => packPathTracingMaterials([{ ior: 1 }]), /IOR/);
  assert.throws(() => packPathTracingMaterials([{ sigmaA: [-1, 0, 0] }]), /finite float32/);
  assert.throws(() => packPathTracingMaterials([{ anisotropy: 1 }]), /anisotropy/);
});

test("path tracing material packing preserves explicit texture-array layer indices", () => {
  const packed = packPathTracingMaterials([{
    baseColorTextureLayer: 3,
    emissionTextureLayer: 5,
    metalRoughnessTextureLayer: 7
  }]);
  const layers = new Uint32Array(packed.buffer);
  assert.deepEqual([...layers.slice(20, 24)], [3, 5, 7, 0xffffffff]);
  assert.throws(() => packPathTracingMaterials([{ baseColorTextureLayer: -1 }]), /unsigned texture-array layer/);
});


test("path tracing accepts the BSSRDF descriptor attached to a layered physical material", () => {
  const packed = packPathTracingMaterials([{
    userData: {
      ggePathTracingMaterial: {
        albedo: [0.7, 0.4, 0.25],
        roughness: 0.3,
        ior: 1.4,
        sigmaA: [0.01, 0.02, 0.03],
        sigmaS: [2.2, 1.8, 1.1],
        anisotropy: 0.82,
        subsurface: true,
        thickness: 1.7
      }
    }
  }]);
  assert.equal(packed[16], 1);
  assert.ok(Math.abs(packed[11] - 1.4) < 1e-6);
  assert.ok(Math.abs(packed[15] - 0.82) < 1e-6);
  assert.ok(Math.abs(packed[17] - 1.7) < 1e-6);
  for (const [actual, expected] of [...packed.slice(8, 11)].map((value, index) => [value, [0.01, 0.02, 0.03][index]])) {
    assert.ok(Math.abs(actual - expected) < 1e-6);
  }
  for (const [actual, expected] of [...packed.slice(12, 15)].map((value, index) => [value, [2.2, 1.8, 1.1][index]])) {
    assert.ok(Math.abs(actual - expected) < 1e-6);
  }
});
