import test from "node:test";
import assert from "node:assert/strict";
import { GraphicsPluginRegistry } from "../src/core/GraphicsPluginRegistry.js";

test("graphics plugins initialize in dependency order and dispose in reverse", async () => {
  const registry = new GraphicsPluginRegistry();
  const calls = [];
  registry.register({ name: "renderer-extension", initialize: () => calls.push("init-extension"), dispose: () => calls.push("dispose-extension") });
  registry.register({ name: "lighting", dependencies: ["renderer-extension"], initialize: () => calls.push("init-lighting"), dispose: () => calls.push("dispose-lighting") });
  assert.deepEqual(registry.resolveOrder(), ["renderer-extension", "lighting"]);
  await registry.initialize({});
  await registry.dispose({});
  assert.deepEqual(calls, ["init-extension", "init-lighting", "dispose-lighting", "dispose-extension"]);
});

test("plugin registry detects missing dependencies and dependency cycles", () => {
  const missing = new GraphicsPluginRegistry();
  missing.register({ name: "lighting", dependencies: ["renderer"] });
  assert.throws(() => missing.resolveOrder(), /Missing graphics plugin dependency/);

  const cyclic = new GraphicsPluginRegistry();
  cyclic.register({ name: "a", dependencies: ["b"] });
  cyclic.register({ name: "b", dependencies: ["a"] });
  assert.throws(() => cyclic.resolveOrder(), /dependency cycle/);
});

test("failed plugin initialization disposes the partially initialized plugin and prior plugins", async () => {
  const registry = new GraphicsPluginRegistry();
  const calls = [];
  registry.register({
    name: "base",
    initialize() { calls.push("base:init"); },
    dispose() { calls.push("base:dispose"); }
  });
  registry.register({
    name: "failing",
    dependencies: ["base"],
    initialize() { calls.push("failing:init"); throw new Error("shader allocation failed"); },
    dispose() { calls.push("failing:rollback"); }
  });

  await assert.rejects(registry.initialize({}), /initialization failed: shader allocation failed/);
  assert.deepEqual(calls, ["base:init", "failing:init", "failing:rollback", "base:dispose"]);
  assert.equal(registry.state, "failed");
  assert.equal(registry.initialized.length, 0);
});

test("dependency resolution failure leaves the registry in a terminal, disposable state", async () => {
  const registry = new GraphicsPluginRegistry();
  registry.register({ name: "lighting", dependencies: ["missing-renderer"] });

  await assert.rejects(registry.initialize({}), /Missing graphics plugin dependency/);
  assert.equal(registry.state, "failed");
  await registry.dispose({});
  assert.equal(registry.state, "disposed");
});

test("disposal failures do not leave a registry reporting itself as ready", async () => {
  const registry = new GraphicsPluginRegistry();
  registry.register({
    name: "broken-disposer",
    dispose() { throw new Error("resource release failed"); }
  });
  await registry.initialize({});

  await assert.rejects(registry.dispose({}), AggregateError);
  assert.equal(registry.state, "disposed");
  assert.equal(registry.initialized.length, 0);
  await registry.dispose({});
});

test("initialization preserves cleanup failures alongside the original plugin error", async () => {
  const registry = new GraphicsPluginRegistry();
  registry.register({
    name: "broken",
    initialize() { throw new Error("initialization failed"); },
    dispose() { throw new Error("rollback failed"); }
  });

  await assert.rejects(
    registry.initialize({}),
    error => error instanceof AggregateError &&
      error.errors.some(item => item.message === "initialization failed") &&
      error.errors.some(item => item.message === "rollback failed")
  );
  assert.equal(registry.state, "failed");
});
