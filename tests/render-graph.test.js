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
test("RenderGraph physically aliases compatible transient textures and releases them once", () => {
  const graph = new RenderGraph();
  const gpuDescriptor = { size: [32, 32], format: "rgba8unorm", usage: 16 };
  graph.createResource("first", { kind: "texture", gpuDescriptor });
  graph.createResource("second", { kind: "texture", gpuDescriptor });
  graph.addPass("write-first", { writes: ["first"] });
  graph.addPass("read-first", { reads: ["first"] });
  graph.addPass("write-second", { writes: ["second"] });

  let creates = 0;
  let destroys = 0;
  const device = {
    createTexture(descriptor) {
      creates += 1;
      return { descriptor, destroy() { destroys += 1; } };
    },
    createBuffer() { throw new Error("Unexpected buffer allocation."); }
  };
  const resources = graph.allocate(device);
  assert.equal(creates, 1);
  assert.equal(resources.get("first"), resources.get("second"));
  graph.dispose();
  assert.equal(destroys, 1);
});

test("RenderGraph resolves a producer declared after its consumer", () => {
  const graph = new RenderGraph();
  graph.createResource("color", { format: "rgba16float" });
  graph.addPass("post-process", { reads: ["color"] });
  graph.addPass("scene", { writes: ["color"] });
  assert.deepEqual(graph.compile().passes.map((pass) => pass.name), ["scene", "post-process"]);
});

test("RenderGraph aliases resources by lifetime even when declaration order is reversed", () => {
  const graph = new RenderGraph();
  graph.createResource("late", { format: "rgba16float", width: 64, height: 64 });
  graph.createResource("early", { format: "rgba16float", width: 64, height: 64 });
  graph.addPass("write-early", { writes: ["early"] });
  graph.addPass("read-early", { reads: ["early"] });
  graph.addPass("write-late", { writes: ["late"] });
  const plan = graph.compile();
  const early = plan.resources.find((resource) => resource.name === "early");
  const late = plan.resources.find((resource) => resource.name === "late");
  assert.equal(early.aliasSlot, late.aliasSlot);
});


test("failed RenderGraph reallocation preserves the previously committed resources", () => {
  const graph = new RenderGraph();
  graph.createResource("color", {
    kind: "texture",
    gpuDescriptor: { size: [16, 16], format: "rgba8unorm", usage: 16 }
  });
  graph.addPass("write-color", { writes: ["color"] });

  let created = 0;
  let destroyed = 0;
  let failNextAllocation = false;
  const device = {
    createTexture(descriptor) {
      if (failNextAllocation) throw new Error("out of GPU memory");
      created++;
      return {
        descriptor,
        destroy() { destroyed++; }
      };
    },
    createBuffer() { throw new Error("Unexpected buffer allocation."); }
  };

  const initial = graph.allocate(device);
  const initialTexture = initial.get("color");
  assert.equal(created, 1);
  assert.equal(destroyed, 0);

  failNextAllocation = true;
  assert.throws(() => graph.allocate(device), /out of GPU memory/);
  assert.equal(graph.physicalResources.get("color"), initialTexture);
  assert.equal(destroyed, 0);

  graph.dispose();
  assert.equal(destroyed, 1);
});

test("successful RenderGraph reallocation commits new resources before releasing old resources", () => {
  const graph = new RenderGraph();
  graph.createResource("color", {
    kind: "texture",
    gpuDescriptor: { size: [16, 16], format: "rgba8unorm", usage: 16 }
  });
  graph.addPass("write-color", { writes: ["color"] });

  const allocations = [];
  const device = {
    createTexture(descriptor) {
      const resource = {
        descriptor,
        destroyed: false,
        destroy() { this.destroyed = true; }
      };
      allocations.push(resource);
      return resource;
    },
    createBuffer() { throw new Error("Unexpected buffer allocation."); }
  };

  const first = graph.allocate(device).get("color");
  const second = graph.allocate(device).get("color");
  assert.notEqual(first, second);
  assert.equal(first.destroyed, true);
  assert.equal(second.destroyed, false);
  assert.equal(graph.physicalResources.get("color"), second);

  graph.dispose();
  assert.equal(second.destroyed, true);
});


test("RenderGraph disposes all owned resources and finalizes even when one destroy call fails", () => {
  const graph = new RenderGraph();
  graph.createResource("color", {
    kind: "texture",
    gpuDescriptor: { size: [16, 16], format: "rgba8unorm", usage: 16 }
  });
  graph.createResource("depth", {
    kind: "texture",
    gpuDescriptor: { size: [16, 16], format: "r32float", usage: 16 }
  });
  graph.addPass("write-color", { writes: ["color"] });
  graph.addPass("write-depth", { writes: ["depth"] });

  const destroyed = [];
  graph.allocate({
    createTexture(descriptor) {
      const label = descriptor.label;
      return {
        destroy() {
          destroyed.push(label);
          if (label.includes("color")) throw new Error("color destroy failed");
        }
      };
    },
    createBuffer() { throw new Error("Unexpected buffer allocation."); }
  });

  assert.throws(() => graph.dispose(), error =>
    error instanceof AggregateError && error.errors.some(item => /color destroy failed/.test(item.message))
  );
  assert.equal(destroyed.length, 2);
  assert.equal(graph.disposed, true);
  assert.equal(graph.ownedResources.size, 0);
  assert.doesNotThrow(() => graph.dispose());
});
