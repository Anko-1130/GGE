import test from "node:test";
import assert from "node:assert/strict";
import { SystemScheduler } from "../src/core/ECS/SystemScheduler.js";

test("systems run by phase, descending priority, then registration order", () => {
  const scheduler = new SystemScheduler();
  const calls = [];
  scheduler.add({ name: "late", phase: "simulation", priority: 0, update: () => calls.push("late") });
  scheduler.add({ name: "first", phase: "input", update: () => calls.push("first") });
  scheduler.add({ name: "priority", phase: "simulation", priority: 10, update: () => calls.push("priority") });
  scheduler.update({}, 1 / 60);
  assert.deepEqual(calls, ["first", "priority", "late"]);
});

test("duplicate names and unknown phases are rejected", () => {
  const scheduler = new SystemScheduler();
  const update = () => {};
  scheduler.add({ name: "unique", update });
  assert.throws(() => scheduler.add({ name: "unique", update }), /already registered/);
  assert.throws(() => scheduler.add({ name: "bad-phase", phase: "render", update }), /Unknown ECS phase/);
});