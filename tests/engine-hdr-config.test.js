import test from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/core/Engine.js";

test("engine validates and retains HDR display configuration before GPU initialization", () => {
  const engine = new Engine({ viewport: {}, hdrOptions: { target: "p3", exposure: 1.25 } });
  assert.equal(engine.hdrOptions.target, "p3");
  assert.equal(engine.hdrOptions.exposure, 1.25);
  assert.equal(engine.hdrOptions.bloom.enabled, true);
});

test("engine merges HDR options without discarding existing bloom controls", () => {
  const engine = new Engine({ viewport: {}, hdrOptions: { target: "rec2020", bloom: { strength: 0.7, radius: 0.3 } } });
  const config = engine.setHDRPipelineOptions({ bloom: { threshold: 1.8 } });
  assert.equal(config.target, "rec2020");
  assert.equal(config.bloom.strength, 0.7);
  assert.equal(config.bloom.radius, 0.3);
  assert.equal(config.bloom.threshold, 1.8);
});

test("engine updates ACES exposure through a validated HDR setting", () => {
  const engine = new Engine({ viewport: {} });
  assert.equal(engine.setHDRExposure(1.6), 1.6);
  assert.equal(engine.hdrOptions.exposure, 1.6);
  assert.throws(() => engine.setHDRExposure(0), /HDR exposure/);
});

test("engine rejects unsupported HDR targets without changing its active configuration", () => {
  const engine = new Engine({ viewport: {}, hdrOptions: { target: "rec709" } });
  assert.throws(() => engine.setHDRPipelineOptions({ target: "unknown" }), /Unsupported ACES 2 display target/);
  assert.equal(engine.hdrOptions.target, "rec709");
});


test("engine prepares DDGI ray misses from the active atmosphere SH9 sampler", async () => {
  const engine = new Engine({ viewport: {} });
  engine.sampleAtmosphereRadiance = (direction) => [
    Math.max(0, direction[0] + 1),
    Math.max(0, direction[1] + 1),
    Math.max(0, direction[2] + 1)
  ];
  const observations = new Float32Array([
    0, 1, 0, 0, 0, 0, 0, 0
  ]);
  const uploaded = [];
  const updatePass = {
    async uploadObservations(data) {
      uploaded.push(new Float32Array(data));
    }
  };
  const prepared = await engine.uploadDDGIObservations(updatePass, observations, {
    missMask: new Uint8Array([1])
  });
  assert.deepEqual([...prepared], [0, 1, 0, 1, 1, 2, 1, 1]);
  assert.deepEqual([...uploaded[0]], [...prepared]);
  assert.deepEqual([...observations], [0, 1, 0, 0, 0, 0, 0, 0]);
  engine.sampleAtmosphereRadiance = null;
  assert.throws(() => engine.prepareDDGIObservations(observations, [1]), /unavailable/);
  engine.ddgiMaterialBridge.dispose();
});
