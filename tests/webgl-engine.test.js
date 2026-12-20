import test from "node:test";
import assert from "node:assert/strict";
import { WebGLEngine } from "../src/core/WebGLEngine.js";

function createResizeHarness(onFrame = null) {
  const engine = Object.create(WebGLEngine.prototype);
  const size = { width: 0, height: 0 };
  engine.viewport = {
    getBoundingClientRect: () => ({ width: 640, height: 480 }),
    querySelector: () => null
  };
  engine.renderer = {
    domElement: { width: 0, height: 0 },
    setPixelRatio() {},
    setSize(width, height) {
      size.width = width;
      size.height = height;
      this.domElement.width = width;
      this.domElement.height = height;
    }
  };
  engine.camera = {
    aspect: 1,
    updateProjectionMatrix() {}
  };
  engine.hdrPipeline = null;
  engine.viewportWidth = 0;
  engine.viewportHeight = 0;
  engine.onFrame = onFrame;
  return { engine, size };
}

test("WebGL resize works when the optional onFrame callback is omitted", () => {
  const { engine, size } = createResizeHarness();
  assert.doesNotThrow(() => engine._handleResize());
  assert.deepEqual(size, { width: 640, height: 480 });
  assert.equal(engine.camera.aspect, 640 / 480);
});

test("WebGL resize reports dimensions when an onFrame callback is supplied", () => {
  const frames = [];
  const { engine } = createResizeHarness((frame) => frames.push(frame));
  engine._handleResize();
  assert.deepEqual(frames, [{ resized: true, width: 640, height: 480 }]);
});
