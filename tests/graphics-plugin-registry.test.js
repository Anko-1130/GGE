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