import test from "node:test";
import assert from "node:assert/strict";
import { estimateTextureBytes } from "../src/core/Resources/TextureMemoryEstimator.js";
import { GPUResourceRegistry } from "../src/core/Resources/GPUResourceRegistry.js";

test("texture memory estimate includes all mip levels", () => {
  assert.equal(estimateTextureBytes({
    size: { width: 64, height: 32, depthOrArrayLayers: 1 },
    format: "rgba16float",
    mipLevelCount: 3
  }), 21_504);
});

test("texture memory estimate handles 3D mip reduction and array layers", () => {
  assert.equal(estimateTextureBytes({
    size: [8, 8, 8], format: "r8unorm", dimension: "3d", mipLevelCount: 4
  }), 585);
  assert.equal(estimateTextureBytes({
    size: [4, 4, 6], format: "rgba8unorm", dimension: "2d", mipLevelCount: 3
  }), 504);
});

test("texture memory estimate accounts for multisampling", () => {
  assert.equal(estimateTextureBytes({
    size: [16, 16], format: "rgba8unorm", sampleCount: 4
  }), 4_096);
});

test("texture memory estimate reports unsupported formats as unknown", () => {
  assert.equal(estimateTextureBytes({
    size: [64, 64], format: "bc7-rgba-unorm"
  }), null);
});

test("texture memory estimate rejects invalid mip and sample combinations", () => {
  assert.throws(() => estimateTextureBytes({
    size: [4, 4], format: "rgba8unorm", mipLevelCount: 4
  }), /mip level count/);
  assert.throws(() => estimateTextureBytes({
    size: [4, 4], format: "rgba8unorm", sampleCount: 4, mipLevelCount: 2
  }), /Multisampled textures/);
});

test("GPUResourceRegistry exposes known estimates and unknown allocations", () => {
  const registry = new GPUResourceRegistry();
  const device = {
    createTexture(descriptor) {
      return { descriptor, destroy() {} };
    },
    createBuffer(descriptor) {
      return { descriptor, destroy() {} };
    }
  };
  registry.attachDevice(device);
  registry.createTexture({
    size: [32, 16], format: "rgba16float", mipLevelCount: 2
  });
  registry.createTexture({
    size: [32, 16], format: "vendor-compressed-format"
  });
  assert.deepEqual(registry.stats, {
    count: 2,
    estimatedBytes: 10_240,
    unknownSizeCount: 1
  });
  registry.disposeAll();
});
