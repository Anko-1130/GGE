import test from "node:test";
import assert from "node:assert/strict";
import { World } from "../src/core/ECS/World.js";

test("World creates entities and queries their components", () => {
  const world = new World();
  const entity = world.createEntity("camera");
  world.addComponent(entity, { type: "Transform", x: 1 });
  world.addComponent(entity, { type: "Camera", fov: 60 });
  assert.equal(world.entityCount, 1);
  assert.deepEqual(world.query("Transform", "Camera")[0].slice(1).map((item) => item.type), ["Transform", "Camera"]);
});

test("destroyEntity removes all components and stale entities are rejected", () => {
  const world = new World();
  const entity = world.createEntity();
  world.addComponent(entity, { type: "Mesh" });
  world.destroyEntity(entity);
  assert.equal(world.query("Mesh").length, 0);
  assert.throws(() => world.addComponent(entity, { type: "Mesh" }), /does not belong/);
});

test("disposed worlds reject future operations", () => {
  const world = new World();
  world.dispose();
  assert.throws(() => world.createEntity(), /disposed/);
});
test("World query preserves the requested component order", () => {
  const world = new World();
  const entity = world.createEntity("ordered");
  world.addComponent(entity, { type: "Large" });
  world.addComponent(entity, { type: "Small" });
  const [, first, second] = world.query("Large", "Small")[0];
  assert.equal(first.type, "Large");
  assert.equal(second.type, "Small");
});

test("World query preserves the requested component order", () => {
  const world = new World();
  const entity = world.createEntity("ordered");
  world.addComponent(entity, { type: "Large" });
  world.addComponent(entity, { type: "Small" });
  const [, first, second] = world.query("Large", "Small")[0];
  assert.equal(first.type, "Large");
  assert.equal(second.type, "Small");
});
