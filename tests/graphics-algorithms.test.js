import test from "node:test";
import assert from "node:assert/strict";
import { calculateCascadeSplits } from "../src/graphics/Shadows/CascadeShadowConfig.js";
import { ProbeGrid } from "../src/graphics/GI/ProbeGrid.js";
import { TemporalHistory } from "../src/graphics/PostProcessing/TemporalHistory.js";
import { createTerrainClipmap } from "../src/graphics/Terrain/ClipmapLayout.js";
import { WindField } from "../src/graphics/Vegetation/WindField.js";
import { createHierarchicalStepSchedule } from "../src/graphics/Reflections/ReflectionConfig.js";

test("cascade splits are increasing and end exactly at far plane", () => {
  const splits = calculateCascadeSplits(0.1, 1000, 4, 0.7);
  assert.equal(splits.length, 4);
  assert.equal(splits.at(-1), 1000);
  assert.ok(splits.every((value, index) => index === 0 || value > splits[index - 1]));
});

test("probe grid maps indices and coordinates consistently", () => {
  const grid = new ProbeGrid({ dimensions: [4, 3, 2], spacing: 2, origin: [1, 2, 3] });
  assert.equal(grid.count, 24);
  assert.deepEqual(grid.getCoordinate(grid.getIndex(2, 1, 1)), [2, 1, 1]);
  assert.deepEqual(grid.getPosition(2, 1, 1), [5, 4, 5]);
});

test("temporal history invalidates after a viewport change", () => {
  const history = new TemporalHistory();
  assert.equal(history.beginFrame(1280, 720).historyValid, false);
  history.commit();
  assert.equal(history.beginFrame(1280, 720).historyValid, true);
  assert.equal(history.beginFrame(640, 480).historyValid, false);
});

test("terrain clipmap emits coarser rings without duplicating the inner patch", () => {
  const tiles = createTerrainClipmap({ levels: 3, resolution: 8 });
  assert.equal(tiles.length, 64 + 48 + 48);
  assert.ok(tiles.some((tile) => tile.lod === 2));
});

test("wind field normalizes its direction and produces finite displacement", () => {
  const wind = new WindField({ direction: [3, 4] });
  assert.ok(Math.abs(Math.hypot(...wind.direction) - 1) < 1e-12);
  assert.ok(Number.isFinite(wind.sample(10, -4, 3.5)));
  assert.equal(wind.toUniformArray(1).length, 8);
});

test("reflection step schedule increases monotonically", () => {
  const steps = createHierarchicalStepSchedule(16, 0.5);
  assert.ok(steps.every((value, index) => index === 0 || value > steps[index - 1]));
});