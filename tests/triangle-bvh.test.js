import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTriangleBVH,
  packTriangleBVH,
  intersectRayTriangleBVH,
  packBVHRays
} from "../src/graphics/WebGPU/TriangleBVH.js";

function makeLayeredTriangles(count) {
  const positions = [];
  for (let i = 0; i < count; i += 1) {
    const z = i;
    positions.push(
      0, 0, z,
      1, 0, z,
      0, 1, z
    );
  }
  return new Float32Array(positions);
}

test("software BVH builds a leaf and intersects a triangle with barycentrics", () => {
  const bvh = buildTriangleBVH(new Float32Array([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0
  ]));
  assert.equal(bvh.nodes.length, 1);
  assert.equal(bvh.triangleCount, 1);
  const hit = intersectRayTriangleBVH(bvh, {
    origin: [0.25, 0.25, 1],
    direction: [0, 0, -1]
  });
  assert.ok(hit);
  assert.equal(hit.distance, 1);
  assert.equal(hit.triangleIndex, 0);
  assert.deepEqual(hit.barycentrics, [0.25, 0.25]);
  assert.deepEqual(hit.normal, [0, 0, 1]);
});

test("software BVH partitions larger meshes and returns the nearest surface hit", () => {
  const bvh = buildTriangleBVH(makeLayeredTriangles(20), null, { maxLeafTriangles: 2 });
  assert.ok(bvh.nodes.length > 1);
  assert.ok(bvh.maximumDepth > 0);
  assert.equal(bvh.triangleCount, 20);
  const hit = intersectRayTriangleBVH(bvh, {
    origin: [0.2, 0.2, 30],
    direction: [0, 0, -1]
  });
  assert.ok(hit);
  assert.equal(hit.triangleIndex, 19);
  assert.equal(hit.distance, 11);
});

test("software BVH correctly reports misses and ray interval exclusions", () => {
  const bvh = buildTriangleBVH(new Float32Array([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0
  ]));
  assert.equal(intersectRayTriangleBVH(bvh, {
    origin: [2, 2, 1],
    direction: [0, 0, -1]
  }), null);
  assert.equal(intersectRayTriangleBVH(bvh, {
    origin: [0.2, 0.2, 1],
    direction: [0, 0, -1]
  }, { tMin: 0.1, tMax: 0.9 }), null);
});

test("software BVH packing matches 48-byte nodes and 64-byte triangles", () => {
  const bvh = buildTriangleBVH(new Float32Array([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0
  ]));
  const packed = packTriangleBVH(bvh);
  assert.equal(packed.nodeWords.byteLength, bvh.nodes.length * 48);
  assert.equal(packed.triangleWords.byteLength, bvh.triangleCount * 64);
  assert.equal(packed.nodeWords[3], 0xffffffff);
  assert.equal(packed.nodeWords[7], 0xffffffff);
  assert.equal(packed.nodeWords[8], 0);
  assert.equal(packed.nodeWords[9], 1);
  const floats = new Float32Array(packed.triangleWords.buffer);
  assert.deepEqual([...floats.slice(0, 12)], [
    0, 0, 0, 0,
    1, 0, 0, 0,
    0, 1, 0, 0
  ]);
  assert.equal(packed.triangleWords[12], 0);
});

test("BVH ray packing creates aligned 32-byte ray records", () => {
  const packed = packBVHRays([{
    origin: [1, 2, 3],
    direction: [0, 0, -1],
    tMin: 0.001,
    tMax: 50
  }]);
  assert.equal(packed.byteLength, 32);
  assert.deepEqual([...packed.slice(0, 3)], [1, 2, 3]);
  assert.ok(Math.abs(packed[3] - 0.001) < 1e-8);
  assert.deepEqual([...packed.slice(4)], [0, 0, -1, 50]);
  assert.throws(() => packBVHRays([{ origin: [0, 0, 0], direction: [0, 0, 0] }]), /cannot be zero/);
});

test("software BVH rejects invalid geometry, options and rays", () => {
  assert.throws(() => buildTriangleBVH(new Float32Array([])), /at least three/);
  assert.throws(() => buildTriangleBVH(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), [0, 1, 4]), /outside/);
  assert.throws(() => buildTriangleBVH(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), null, { maxDepth: 0 }), /maxDepth/);
  const bvh = buildTriangleBVH(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]));
  assert.throws(() => intersectRayTriangleBVH(bvh, {
    origin: [0, 0, 0],
    direction: [0, 0, 0]
  }), /cannot be zero/);
});

test("BVH preserves and interpolates vertex normals, UVs and triangle material IDs", () => {
  const bvh = buildTriangleBVH(
    new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    null,
    {
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
      materialIds: new Uint32Array([17])
    }
  );
  const hit = intersectRayTriangleBVH(bvh, {
    origin: [0.25, 0.25, 1],
    direction: [0, 0, -1]
  });
  assert.deepEqual(hit.uv, [0.25, 0.25]);
  assert.deepEqual(hit.shadingNormal, [0, 0, 1]);
  assert.equal(hit.materialId, 17);
  const packed = packTriangleBVH(bvh);
  assert.equal(packed.attributeWords.byteLength, 64);
  assert.equal(packed.triangleWords[13], 17);
  assert.equal(packed.attributeWords[15], 3);
});

test("BVH validates optional vertex attributes and triangle material tables", () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.throws(() => buildTriangleBVH(positions, null, { normals: [0, 0, 1] }), /one finite float32 vec3/);
  assert.throws(() => buildTriangleBVH(positions, null, { uvs: [0, 0] }), /one finite float32 vec2/);
  assert.throws(() => buildTriangleBVH(positions, null, { materialIds: [1, -1] }), /one uint32/);
});
