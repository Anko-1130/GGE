import test from "node:test";
import assert from "node:assert/strict";
import { RenderGraph } from "../src/graphics/RenderGraph/RenderGraph.js";

test("RenderGraph schedules resource dependencies and aliases non-overlapping transients", () => {
  const graph = new RenderGraph();
  graph.createResource("a", { format: "rgba16float", width: 64, height: 64 });
  graph.createResource("b", { format: "rgba16float", width: 64, height: 64 });
  graph.addPass("produce-a", { writes: ["a"] });
  graph.addPass("consume-a", { reads: ["a"] });
  graph.addPass("produce-b", { writes: ["b"] });
  const plan = graph.compile();
  const a = plan.resources.find((resource) => resource.name === "a");
  const b = plan.resources.find((resource) => resource.name === "b");
  assert.equal(a.aliasSlot, b.aliasSlot);
  assert.deepEqual(plan.passes.map((pass) => pass.name), ["produce-a", "consume-a", "produce-b"]);
});

test("RenderGraph rejects read-before-write and same-pass feedback", () => {
  const graph = new RenderGraph();
  graph.createResource("transient", { format: "r32float" });
  graph.addPass("bad-reader", { reads: ["transient"] });
  assert.throws(() => graph.compile(), /Read-before-write/);

  const second = new RenderGraph();
  second.importResource("history");
  assert.throws(() => second.addPass("feedback", { reads: ["history"], writes: ["history"] }), /feedback/);
});

test("RenderGraph rejects dependency cycles", () => {
  const graph = new RenderGraph();
  graph.addPass("a", { after: ["b"] });
  graph.addPass("b", { after: ["a"] });
  assert.throws(() => graph.compile(), /dependency cycle/);
});

test("RenderGraph executes compiled passes in dependency order", () => {
  const graph = new RenderGraph();
  const result = [];
  graph.addPass("dependent", { after: ["source"], execute: () => result.push("dependent") });
  graph.addPass("source", { execute: () => result.push("source") });
  graph.execute();
  assert.deepEqual(result, ["source", "dependent"]);
});