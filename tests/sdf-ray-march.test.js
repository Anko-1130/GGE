import test from "node:test";
import assert from "node:assert/strict";
import {
  createSDFScene,
  evaluateSDFScene,
  estimateSDFNormal,
  marchSDFRay,
  packSDFPrimitives
} from "../src/graphics/WebGPU/SDFRayMarch.js";

test("analytic sphere SDF traces a surface hit with normal and material identity", () => {
  const scene = createSDFScene([
    { type: "sphere", center: [0, 0, 0], radius: 1, materialId: 7 }
  ]);
  const hit = marchSDFRay(scene, {
    origin: [0, 0, 3],
    direction: [0, 0, -1]
  });
  assert.ok(hit);
  assert.equal(hit.status, "hit");
  assert.ok(Math.abs(hit.distance - 2) < 0.002);
  assert.equal(hit.materialId, 7);
  assert.equal(hit.primitiveIndex, 0);
  assert.ok(hit.steps > 1);
  assert.ok(Math.abs(hit.normal[2] - 1) < 0.002);
});

test("sphere tracing also converges from inside a signed-distance surface", () => {
  const scene = createSDFScene([
    { type: "sphere", center: [0, 0, 0], radius: 1 }
  ]);
  const hit = marchSDFRay(scene, {
    origin: [0, 0, 0],
    direction: [1, 0, 0]
  });
  assert.ok(hit);
  assert.ok(Math.abs(hit.distance - 1) < 0.002);
  assert.ok(hit.normal[0] > 0.99);
});

test("SDF union selects the nearest primitive and its material", () => {
  const scene = createSDFScene([
    { type: "sphere", center: [0, 0, 0], radius: 1, materialId: 2 },
    { type: "sphere", center: [0, 0, 3], radius: 1, materialId: 9 }
  ]);
  const sample = evaluateSDFScene(scene, [0, 0, 0]);
  assert.equal(sample.primitiveIndex, 0);
  assert.equal(sample.materialId, 2);
  assert.equal(sample.distance, -1);
  const hit = marchSDFRay(scene, {
    origin: [0, 0, 5],
    direction: [0, 0, -1]
  });
  assert.ok(hit);
  assert.equal(hit.primitiveIndex, 1);
  assert.equal(hit.materialId, 9);
  assert.ok(Math.abs(hit.distance - 1) < 0.002);
});

test("rounded box, capsule and torus analytic distance functions are stable", () => {
  const roundedBox = createSDFScene([
    { type: "roundedBox", center: [0, 0, 0], halfExtents: [1, 1, 1], rounding: 0.2 }
  ]);
  assert.ok(Math.abs(evaluateSDFScene(roundedBox, [2, 0, 0]).distance - 1.0) < 1e-6);

  const capsule = createSDFScene([
    { type: "capsule", a: [0, -1, 0], b: [0, 1, 0], radius: 0.5 }
  ]);
  assert.ok(Math.abs(evaluateSDFScene(capsule, [1, 0, 0]).distance - 0.5) < 1e-12);

  const torus = createSDFScene([
    { type: "torus", center: [0, 0, 0], majorRadius: 1, minorRadius: 0.25 }
  ]);
  assert.ok(Math.abs(evaluateSDFScene(torus, [1.25, 0, 0]).distance) < 1e-12);
});

test("SDF normal estimation returns a normalized finite gradient", () => {
  const scene = createSDFScene([
    { type: "sphere", center: [0, 0, 0], radius: 2 }
  ]);
  const normal = estimateSDFNormal(scene, [0, 2, 0]);
  assert.ok(Math.abs(normal[0]) < 1e-5);
  assert.ok(normal[1] > 0.999);
  assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-12);
});

test("SDF primitive packing preserves the 64-byte WGSL record layout", () => {
  const scene = createSDFScene([
    { type: "sphere", center: [1, 2, 3], radius: 4, materialId: 5 },
    { type: "roundedBox", center: [0, 0, 0], halfExtents: [2, 3, 4], rounding: 0.2, materialId: 6 },
    { type: "capsule", a: [0, -1, 0], b: [0, 1, 0], radius: 0.5, materialId: 7 },
    { type: "torus", center: [2, 0, 0], majorRadius: 1, minorRadius: 0.25, materialId: 8 }
  ]);
  const packed = packSDFPrimitives(scene);
  assert.equal(packed.strideBytes, 64);
  assert.equal(packed.words.byteLength, 4 * 64);
  const floats = new Float32Array(packed.words.buffer);
  assert.deepEqual([...packed.words.slice(0, 2)], [0, 5]);
  assert.deepEqual([...floats.slice(4, 8)], [1, 2, 3, 4]);
  assert.deepEqual([...packed.words.slice(16, 18)], [1, 6]);
  assert.deepEqual([...floats.slice(24, 28)], [2, 3, 4, 0.2].map(Math.fround));
  assert.deepEqual([...packed.words.slice(32, 34)], [2, 7]);
  assert.deepEqual([...floats.slice(36, 40)], [0, -1, 0, 0.5]);
  assert.deepEqual([...packed.words.slice(48, 50)], [3, 8]);
  assert.deepEqual([...floats.slice(52, 56)], [2, 0, 0, 1]);
  assert.equal(floats[56], 0.25);
});

test("SDF tracing reports misses and validates unsafe marching parameters", () => {
  const scene = createSDFScene([
    { type: "sphere", center: [0, 0, 0], radius: 1 }
  ]);
  assert.equal(marchSDFRay(scene, {
    origin: [0, 0, 3],
    direction: [0, 1, 0],
    tMax: 2
  }), null);
  assert.throws(() => marchSDFRay(scene, {
    origin: [0, 0, 3],
    direction: [0, 0, -1]
  }, { minStep: 0.01, epsilon: 0.001 }), /must not exceed/);
  assert.throws(() => createSDFScene([
    { type: "constructor" }
  ]), /Unsupported SDF primitive/);
  assert.throws(() => createSDFScene([
    { type: "torus", center: [0, 0, 0], majorRadius: 0.2, minorRadius: 0.4 }
  ]), /smaller than/);
});

test("large SDF scenes build a balanced bounds hierarchy and preserve source material IDs", () => {
  const primitives = Array.from({ length: 257 }, (_, index) => ({
    type: "sphere",
    center: [index * 8 - 1024, (index % 7) * 3, (index % 11) * 2],
    radius: 0.75,
    materialId: index + 100
  }));
  const scene = createSDFScene(primitives);
  assert.ok(scene.hierarchy.nodes.length > 1);
  assert.ok(scene.hierarchy.nodes.length < primitives.length);
  assert.equal(scene.hierarchy.orderedPrimitiveIndices.length, primitives.length);
  assert.equal(new Set(scene.hierarchy.orderedPrimitiveIndices).size, primitives.length);

  for (const sourceIndex of [0, 17, 128, 256]) {
    const primitive = primitives[sourceIndex];
    const sample = evaluateSDFScene(scene, primitive.center);
    assert.ok(Math.abs(sample.distance + primitive.radius) < 1e-6);
    assert.equal(sample.primitiveIndex, sourceIndex);
    assert.equal(sample.materialId, sourceIndex + 100);
  }

  const packed = packSDFPrimitives(scene);
  assert.equal(packed.nodeStrideBytes, 48);
  assert.equal(packed.nodeWords.byteLength, packed.nodeCount * 48);
  assert.equal(packed.words.byteLength, primitives.length * 64);
  const ordered = scene.hierarchy.orderedPrimitiveIndices;
  for (let leafRecord = 0; leafRecord < ordered.length; leafRecord += 1) {
    assert.equal(packed.words[leafRecord * 16 + 2], ordered[leafRecord]);
    assert.equal(packed.words[leafRecord * 16 + 1], ordered[leafRecord] + 100);
  }
});

test("SDF hierarchy keeps bounds conservative for capsule and torus shapes", () => {
  const scene = createSDFScene([
    { type: "capsule", a: [-3, 0, 0], b: [3, 0, 0], radius: 1, materialId: 4 },
    { type: "torus", center: [20, 0, 0], majorRadius: 4, minorRadius: 0.5, materialId: 9 },
    ...Array.from({ length: 8 }, (_, index) => ({
      type: "sphere", center: [100 + index * 5, 0, 0], radius: 1
    }))
  ]);
  assert.equal(evaluateSDFScene(scene, [0, 0, 0]).materialId, 4);
  assert.equal(evaluateSDFScene(scene, [24.5, 0, 0]).materialId, 9);
});
