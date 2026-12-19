import test from "node:test";
import assert from "node:assert/strict";
import { getNativePixelRatio } from "../src/core/Renderer/NativePixelRatio.js";

test("native pixel ratio preserves high-density device pixel counts", () => {
  assert.equal(getNativePixelRatio(1), 1);
  assert.equal(getNativePixelRatio(1.5), 1.5);
  assert.equal(getNativePixelRatio(2), 2);
  assert.equal(getNativePixelRatio(2.75), 2.75);
  assert.equal(getNativePixelRatio(4), 4);
});

test("native pixel ratio validates invalid runtime values without imposing a quality cap", () => {
  assert.equal(getNativePixelRatio(0), 1);
  assert.equal(getNativePixelRatio(-1), 1);
  assert.equal(getNativePixelRatio(Number.NaN), 1);
  assert.equal(getNativePixelRatio(Number.POSITIVE_INFINITY), 1);
});
