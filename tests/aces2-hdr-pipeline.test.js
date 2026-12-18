import test from "node:test";
import assert from "node:assert/strict";
import {
  createHDRPipelineConfig,
  DEFAULT_HDR_PIPELINE_CONFIG
} from "../src/graphics/PostProcessing/HDRPipelineConfig.js";

test("HDR pipeline defaults to the ACES 2 Rec.709 SDR target", () => {
  const config = createHDRPipelineConfig();
  assert.equal(config.target, "rec709");
  assert.equal(config.exposure, 1);
  assert.equal(config.bloom.enabled, DEFAULT_HDR_PIPELINE_CONFIG.bloom.enabled);
});

for (const target of ["rec709", "p3", "rec2020"]) {
  test(`HDR pipeline accepts the ${target} ACES 2 target`, () => {
    assert.equal(createHDRPipelineConfig({ target }).target, target);
  });
}

test("HDR pipeline rejects unknown ACES 2 display targets", () => {
  assert.throws(
    () => createHDRPipelineConfig({ target: "unknown-display" }),
    /Unsupported ACES 2 display target/
  );
});

test("HDR pipeline keeps exposure and bloom configuration immutable", () => {
  const config = createHDRPipelineConfig({
    exposure: 1.75,
    target: "p3",
    bloom: { enabled: false, threshold: 2.5 }
  });
  assert.equal(config.exposure, 1.75);
  assert.equal(config.target, "p3");
  assert.equal(config.bloom.enabled, false);
  assert.equal(config.bloom.threshold, 2.5);
  assert.ok(Object.isFrozen(config));
  assert.ok(Object.isFrozen(config.bloom));
});
