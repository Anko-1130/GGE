import test from "node:test";
import assert from "node:assert/strict";
import { WebGLHDRPipeline } from "../src/graphics/WebGL/WebGLHDRPipeline.js";

function createRenderer(sampleCounts) {
  let target = null;
  const gl = {
    MAX_SAMPLES: 1,
    RENDERBUFFER: 2,
    RGBA16F: 3,
    SAMPLES: 4,
    FRAMEBUFFER: 5,
    FRAMEBUFFER_COMPLETE: 6,
    getExtension: name => name === "EXT_color_buffer_float" ? {} : null,
    getParameter: name => name === 1 ? 8 : null,
    getInternalformatParameter: () => new Int32Array(sampleCounts),
    checkFramebufferStatus: () => 6
  };
  return {
    isWebGLRenderer: true,
    context: gl,
    toneMapping: 1,
    outputColorSpace: "srgb",
    getContext: () => gl,
    getRenderTarget: () => target,
    setRenderTarget: value => { target = value; }
  };
}

test("WebGL HDR rejects devices without the exact RGBA16F MSAA sample count", () => {
  const renderer = createRenderer([2]);
  assert.throws(
    () => new WebGLHDRPipeline(renderer, { samples: 4 }),
    /requires 4x RGBA16F MSAA.*exposes \[2\]/
  );
});

test("WebGL HDR uses the explicitly verified RGBA16F MSAA count", () => {
  const renderer = createRenderer([8, 4, 2]);
  const pipeline = new WebGLHDRPipeline(renderer, { samples: 4 });
  assert.equal(pipeline.sampleCount, 4);
  assert.equal(pipeline.target.width, 1);
  pipeline.dispose();
});

test("WebGL HDR refuses to assume multisample support when the format query is missing", () => {
  const renderer = createRenderer([4]);
  delete renderer.context.getInternalformatParameter;
  assert.throws(
    () => new WebGLHDRPipeline(renderer, { samples: 4 }),
    /cannot verify RGBA16F multisample support/
  );
});
