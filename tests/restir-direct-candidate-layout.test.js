import test from "node:test";
import assert from "node:assert/strict";
import {
  packRestirSurfaces,
  packRestirLights,
  packRestirReprojectionMap,
  packRestirSpatialNeighbors,
  RESTIR_SURFACE_STRIDE_BYTES,
  RESTIR_LIGHT_STRIDE_BYTES,
  RESTIR_INVALID_PIXEL
} from "../src/graphics/WebGPU/RestirCandidateLayout.js";

test("ReSTIR surfaces pack normalized frame vectors and material parameters", () => {
  const packed = packRestirSurfaces([{
    position: [1, 2, 3],
    normal: [0, 2, 0],
    roughness: 0.4,
    albedo: [0.8, 0.4, 0.2],
    metalness: 0.65,
    viewDirection: [0, 0, 4]
  }]);
  assert.equal(packed.byteLength, RESTIR_SURFACE_STRIDE_BYTES);
  assert.deepEqual([...packed.slice(0, 4)], [1, 2, 3, 1]);
  assert.deepEqual([...packed.slice(4, 7)], [0, 1, 0]);
  assert.ok(Math.abs(packed[7] - 0.4) < 1e-6);
  assert.ok([...packed.slice(8, 12)].every((value, index) =>
    Math.abs(value - [0.8, 0.4, 0.2, 0.65][index]) < 1e-6
  ));
  assert.deepEqual([...packed.slice(12, 16)], [0, 0, 1, 0]);
});

test("ReSTIR light table supports directional point and spot records", () => {
  const packed = packRestirLights([
    { type: "directional", direction: [0, -2, 0], radiance: [2, 2, 2], intensity: 3 },
    { type: "point", position: [1, 2, 3], range: 20, radiance: [1, 0.5, 0.25] },
    { type: "spot", position: [2, 3, 4], direction: [0, -1, 0], range: 30,
      radiance: [4, 3, 2], outerConeCos: 0.7, innerConeCos: 0.9 }
  ]);
  assert.equal(packed.byteLength, 3 * RESTIR_LIGHT_STRIDE_BYTES);
  assert.equal(packed[3], 0);
  assert.equal(packed[19], 1);
  assert.equal(packed[35], 2);
  assert.ok(Math.abs(packed[44] - 0.7) < 1e-6);
  assert.ok(Math.abs(packed[45] - 0.9) < 1e-6);
});

test("ReSTIR reprojection and spatial maps preserve invalid sentinels and validate bounds", () => {
  const reprojection = packRestirReprojectionMap([3, null, 0, RESTIR_INVALID_PIXEL]);
  assert.deepEqual([...reprojection], [3, RESTIR_INVALID_PIXEL, 0, RESTIR_INVALID_PIXEL]);
  const neighbors = packRestirSpatialNeighbors([
    [1, 2, RESTIR_INVALID_PIXEL, 3],
    [0, 2, 3, RESTIR_INVALID_PIXEL],
    [0, 1, 3, RESTIR_INVALID_PIXEL],
    [0, 1, 2, RESTIR_INVALID_PIXEL]
  ]);
  assert.equal(neighbors.byteLength, 4 * 16);
  assert.equal(neighbors[2], RESTIR_INVALID_PIXEL);
  assert.throws(() => packRestirReprojectionMap([4, 0], 2), /previous frame/);
  assert.throws(() => packRestirSpatialNeighbors([[0, 0, 0, 0]], 1), /own pixel/);
  assert.throws(() => packRestirSpatialNeighbors([[0, 0, 0]], 1), /exactly four/);
});

test("ReSTIR input packers reject invalid frames and light distributions", () => {
  assert.throws(() => packRestirSurfaces([]), /at least one/);
  assert.throws(() => packRestirSurfaces([{
    position: [0, 0, 0], normal: [0, 0, 0], roughness: 0.5,
    albedo: [1, 1, 1], viewDirection: [0, 0, 1]
  }]), /non-zero/);
  assert.throws(() => packRestirLights([{ type: "directional", direction: [0, 0, 0], radiance: [1, 1, 1] }]), /non-zero/);
  assert.throws(() => packRestirLights([{ type: "spot", direction: [0, -1, 0], radiance: [1, 1, 1], outerConeCos: 0.9, innerConeCos: 0.8 }]), /inner cone/);
});
