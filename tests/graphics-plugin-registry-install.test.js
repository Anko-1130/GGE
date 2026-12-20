import test from "node:test";
import assert from "node:assert/strict";
import { GraphicsPluginRegistry } from "../src/core/GraphicsPluginRegistry.js";

test("graphics plugins can be installed after core initialization in dependency order", async () => {
  const registry = new GraphicsPluginRegistry();
  const events = [];
  const context = { marker: "test-context" };

  await registry.initialize(context);
  await registry.install({
    name: "base",
    async initialize(received) {
      assert.equal(received, context);
      events.push("base:init");
    },
    update() { events.push("base:update"); },
    dispose() { events.push("base:dispose"); }
  }, context);

  await registry.install({
    name: "dependent",
    dependencies: ["base"],
    async initialize(received) {
      assert.equal(received, context);
      events.push("dependent:init");
    },
    update() { events.push("dependent:update"); },
    dispose() { events.push("dependent:dispose"); }
  }, context);

  registry.update(context, 1 / 60, 1);
  await registry.dispose(context);

  assert.deepEqual(events, [
    "base:init",
    "dependent:init",
    "base:update",
    "dependent:update",
    "dependent:dispose",
    "base:dispose"
  ]);
});

test("late plugin installation rejects dependencies that are not initialized", async () => {
  const registry = new GraphicsPluginRegistry();
  await registry.initialize({});

  await assert.rejects(
    registry.install({
      name: "orphan",
      dependencies: ["missing"],
      initialize() { throw new Error("must not initialize"); }
    }, {}),
    /requires initialized dependency "missing"/
  );

  assert.equal(registry.plugins.has("orphan"), false);
  assert.equal(registry.initialized.length, 0);
});

test("failed late plugin initialization cleans up partial resources and registration", async () => {
  const registry = new GraphicsPluginRegistry();
  const events = [];
  await registry.initialize({});

  await assert.rejects(
    registry.install({
      name: "broken",
      initialize() { events.push("init"); throw new Error("test failure"); },
      dispose() { events.push("dispose"); }
    }, {}),
    /installation failed: test failure/
  );

  assert.deepEqual(events, ["init", "dispose"]);
  assert.equal(registry.plugins.has("broken"), false);
  assert.equal(registry.initialized.length, 0);
});
