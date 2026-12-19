import test from "node:test";
import assert from "node:assert/strict";
import { buildTriangleBVH } from "../src/graphics/WebGPU/TriangleBVH.js";
import { buildSceneBVH, intersectRaySceneBVH, packSceneBVH } from "../src/graphics/WebGPU/SceneBVH.js";

const triangle = buildTriangleBVH(
  new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  null,
  {
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
    materialIds: new Uint32Array([5])
  }
);

test("scene TLAS transforms instance rays and evaluates hit material and surface attributes", () => {
  const scene = buildSceneBVH([{
    bvh: triangle,
    matrixWorld: [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0.5, 0, 5, 0, 2, 1],
    materialBase: 100
  }]);
  const hit = intersectRaySceneBVH(scene, {
    origin: [5.5, 0.75, 3],
    direction: [0, 0, -1]
  });
  assert.ok(hit);
  assert.equal(hit.distance, 1);
  assert.deepEqual(hit.position, [5.5, 0.75, 2]);
  assert.deepEqual(hit.uv, [0.25, 0.25]);
  assert.deepEqual(hit.normal, [0, 0, 1]);
  assert.deepEqual(hit.shadingNormal, [0, 0, 1]);
  assert.equal(hit.materialId, 105);
  assert.equal(hit.instanceIndex, 0);
});

test("scene TLAS rejects singular or non-affine transforms", () => {
  assert.throws(() => buildSceneBVH([{
    bvh: triangle,
    matrixWorld: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]
  }]), /invertible/);
  assert.throws(() => buildSceneBVH([{
    bvh: triangle,
    matrixWorld: [1, 0, 0, 0.1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  }]), /affine/);
});

test("scene TLAS traverses large transformed instance sets and packs GPU hierarchy tables", () => {
  const instances = Array.from({ length: 33 }, (_, index) => ({
    bvh: triangle,
    matrixWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, index * 4, 0, 0, 1],
    materialBase: index * 10
  }));
  const scene = buildSceneBVH(instances, { maxLeafInstances: 2 });
  assert.ok(scene.tlas.nodes.length > 1);
  const hit = intersectRaySceneBVH(scene, {
    origin: [128.25, 0.25, 2],
    direction: [0, 0, -1]
  });
  assert.ok(hit);
  assert.equal(hit.instanceIndex, 32);
  assert.equal(hit.materialId, 325);
  const packed = packSceneBVH(scene);
  assert.equal(packed.tlasNodeWords.byteLength, packed.tlasNodeCount * 48);
  assert.equal(packed.blasNodeWords.byteLength, packed.blasNodeCount * 48);
  assert.equal(packed.triangleWords.byteLength, packed.triangleCount * 64);
  assert.equal(packed.attributeWords.byteLength, packed.triangleCount * 64);
  assert.equal(packed.instanceWords.byteLength, packed.instanceCount * 144);
  assert.equal(packed.instanceIndices.length, packed.instanceCount);
});
