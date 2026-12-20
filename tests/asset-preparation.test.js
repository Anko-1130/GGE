import test from "node:test";
import assert from "node:assert/strict";
import { inspectAssetHeader } from "../src/app/asset-file-inspector.js";

test("asset header inspector recognizes PNG without reading the complete image", () => {
  const header = Uint8Array.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
  const result = inspectAssetHeader(header, { name: "texture.png", size: 1048576, mimeType: "image/png" });
  assert.equal(result.format, "png");
  assert.equal(result.headerValidated, true);
  assert.equal(result.size, 1048576);
});

test("asset header inspector validates GLB v2 length and magic", () => {
  const header = new Uint8Array(12);
  header.set([0x67,0x6c,0x54,0x46], 0);
  const view = new DataView(header.buffer);
  view.setUint32(4, 2, true);
  view.setUint32(8, 12, true);
  assert.equal(inspectAssetHeader(header, { name: "scene.glb", size: 12 }).format, "glb");
  assert.throws(() => inspectAssetHeader(header, { name: "scene.glb", size: 24 }), /does not match/);
  header[0] = 0;
  assert.throws(() => inspectAssetHeader(header, { name: "scene.glb", size: 12 }), /magic/);
});
