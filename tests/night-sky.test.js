import test from "node:test";
import assert from "node:assert/strict";
import { Color, DataTexture, Mesh, Points, Scene } from "three";
import { ensureNightSky } from "../src/graphics/Environment/NightSky.js";

test("creates a camera-anchored procedural night sky with a layered deep-sky field", () => {
  const scene = new Scene();
  scene.background = new Color("#ffffff");

  const sky = ensureNightSky(scene);
  assert.equal(scene.background.getHexString(), "020307");
  assert.equal(sky.name, "GGE Procedural Night Sky");
  assert.equal(sky.userData.ggeEnvironment, true);

  const nebula = sky.children.find(object => object.name === "GGE Milky Way Nebula");
  const starfield = sky.children.find(object => object.name === "GGE Deep-Sky Starfield");
  const luminous = sky.children.find(object => object.name === "GGE Luminous Stars");
  const brilliant = sky.children.find(object => object.name === "GGE Brilliant Stars");

  assert.ok(nebula?.isMesh);
  assert.ok(nebula.material.map instanceof DataTexture);
  assert.ok(starfield instanceof Points);
  assert.ok(luminous instanceof Points);
  assert.ok(brilliant instanceof Points);
  assert.equal(starfield.geometry.getAttribute("position").count, 42000);
  assert.equal(luminous.geometry.getAttribute("position").count, 1200);
  assert.equal(brilliant.geometry.getAttribute("position").count, 160);
  assert.equal(starfield.geometry.getAttribute("color").count, 42000);
  assert.equal(starfield.frustumCulled, false);
  assert.equal(nebula.frustumCulled, false);
  assert.equal(typeof starfield.onBeforeRender, "function");
});

test("reuses one sky environment when a scene is initialized more than once", () => {
  const scene = new Scene();
  const first = ensureNightSky(scene);
  const second = ensureNightSky(scene);
  assert.equal(first, second);
  assert.equal(scene.children.filter(object => object.name === "GGE Procedural Night Sky").length, 1);
  assert.equal(scene.children.length, 1);
});

test("does not allow the environment helper to become an editable scene object", () => {
  const scene = new Scene();
  const sky = ensureNightSky(scene);
  const environmentNodes = [];
  sky.traverse(object => environmentNodes.push(object));
  assert.ok(environmentNodes.every(object => object.userData.ggeEnvironment === true));
});


test("shares immutable sky GPU assets between independent scene documents", () => {
  const firstScene = new Scene();
  const secondScene = new Scene();
  const firstSky = ensureNightSky(firstScene);
  const secondSky = ensureNightSky(secondScene);
  const firstStars = firstSky.children.find(object => object.name === "GGE Deep-Sky Starfield");
  const secondStars = secondSky.children.find(object => object.name === "GGE Deep-Sky Starfield");
  const firstNebula = firstSky.children.find(object => object.name === "GGE Milky Way Nebula");
  const secondNebula = secondSky.children.find(object => object.name === "GGE Milky Way Nebula");

  assert.notEqual(firstSky, secondSky);
  assert.notEqual(firstStars, secondStars);
  assert.equal(firstStars.geometry, secondStars.geometry);
  assert.equal(firstStars.material, secondStars.material);
  assert.equal(firstNebula.geometry, secondNebula.geometry);
  assert.equal(firstNebula.material, secondNebula.material);
  assert.equal(typeof secondStars.onBeforeRender, "function");
});
