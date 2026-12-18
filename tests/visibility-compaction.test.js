import test from "node:test";
import assert from "node:assert/strict";
import { packLightClusterBounds } from "../src/graphics/Lighting/LightClusterBounds.js";

test("light cluster bounds pack into aligned eight-word GPU records", () => {
  const packed = packLightClusterBounds([
    { min: [0, 1, 2], max: [3, 4, 5] },
    { min: [1, 0, 0], max: [1, 0, 0] }
  ], [4, 5, 6]);
  assert.equal(packed.length, 16);
  assert.deepEqual([...packed.slice(0, 8)], [0, 1, 2, 0, 3, 4, 5, 0]);
  assert.throws(() => packLightClusterBounds([{ min: [0, 0, 0], max: [4, 0, 0] }], [4, 4, 4]), /outside/);
});

export function compactVisibilityReference(flags, { vertexCount = 0, firstVertex = 0, firstInstance = 0 } = {}) {
  if (!(flags instanceof Uint32Array)) throw new TypeError("Visibility flags must be Uint32Array.");
  const visibleIndices = [];
  flags.forEach((flag, index) => { if (flag !== 0) visibleIndices.push(index); });
  return {
    visibleIndices: Uint32Array.from(visibleIndices),
    indirectArguments: new Uint32Array([vertexCount, visibleIndices.length, firstVertex, firstInstance])
  };
}

test("visibility reference compaction creates valid indexed instance arguments", () => {
  const result = compactVisibilityReference(new Uint32Array([1, 0, 1, 1, 0]), {
    vertexCount: 72,
    firstVertex: 4,
    firstInstance: 2
  });
  assert.deepEqual([...result.visibleIndices], [0, 2, 3]);
  assert.deepEqual([...result.indirectArguments], [72, 3, 4, 2]);
});
