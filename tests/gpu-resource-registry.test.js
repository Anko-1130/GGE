import test from "node:test";
import assert from "node:assert/strict";
import { GPUResourceRegistry } from "../src/core/Resources/GPUResourceRegistry.js";

test("GPUResourceRegistry retains ownership when a single resource release fails", () => {
  const registry = new GPUResourceRegistry();
  const resource = {};
  let attempts = 0;
  registry.track(resource, {
    label: "retryable-resource",
    dispose() {
      attempts++;
      if (attempts === 1) throw new Error("device resource still in use");
    }
  });

  assert.throws(() => registry.release(resource), /still in use/);
  assert.equal(registry.stats.count, 1);
  assert.equal(registry.release(resource), true);
  assert.equal(registry.stats.count, 0);
  assert.equal(attempts, 2);
  assert.equal(registry.release(resource), false);
});

test("GPUResourceRegistry disposeAll attempts every resource even when one disposer fails", () => {
  const registry = new GPUResourceRegistry();
  const calls = [];
  registry.track({}, { label: "first", dispose() { calls.push("first"); } });
  registry.track({}, { label: "second", dispose() { calls.push("second"); throw new Error("failed"); } });
  registry.track({}, { label: "third", dispose() { calls.push("third"); } });

  const previousWarn = console.warn;
  try {
    console.warn = () => {};
    registry.disposeAll();
  } finally {
    console.warn = previousWarn;
  }

  assert.deepEqual(calls, ["third", "second", "first"]);
  assert.equal(registry.stats.count, 0);
  assert.throws(() => registry.track({}), /disposed/);
});


test("GPUResourceRegistry validates texture descriptors before allocating device textures", () => {
  const registry = new GPUResourceRegistry();
  let creates = 0;
  registry.attachDevice({
    createTexture() {
      creates++;
      return { destroy() {} };
    }
  });

  assert.throws(
    () => registry.createTexture({
      size: [16, 16],
      format: "rgba8unorm",
      mipLevelCount: 999
    }),
    /mip level count exceeds/
  );
  assert.equal(creates, 0);
  assert.equal(registry.stats.count, 0);
});
