import test from "node:test";
import assert from "node:assert/strict";
import { RenderGraph } from "../src/graphics/RenderGraph/RenderGraph.js";

test("RenderGraph rejects a pass that depends on itself", () => {
  const graph = new RenderGraph();
  graph.addPass("self", { after: ["self"] });
  assert.throws(() => graph.compile(), /cannot depend on itself/);
});

test("RenderGraph requires dependency and resource declarations to be arrays", () => {
  const graph = new RenderGraph();
  graph.importResource("input");
  assert.throws(
    () => graph.addPass("invalid-reads", { reads: "input" }),
    /reads must be an array/
  );
  assert.throws(
    () => graph.addPass("invalid-dependency", { after: "source" }),
    /dependencies must be an array/
  );
});

test("RenderGraph rejects duplicate resource and dependency declarations", () => {
  const graph = new RenderGraph();
  graph.importResource("input");
  assert.throws(
    () => graph.addPass("duplicate-reads", { reads: ["input", "input"] }),
    /duplicate reads entry/
  );
  assert.throws(
    () => graph.addPass("duplicate-dependencies", { after: ["source", "source"] }),
    /duplicate dependencies entry/
  );
});

test("RenderGraph rejects empty or non-string declaration entries", () => {
  const graph = new RenderGraph();
  graph.importResource("input");
  assert.throws(
    () => graph.addPass("empty-read", { reads: [""] }),
    /invalid reads entry/
  );
  assert.throws(
    () => graph.addPass("non-string-dependency", { after: [42] }),
    /invalid dependencies entry/
  );
});
