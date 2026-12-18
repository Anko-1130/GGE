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
