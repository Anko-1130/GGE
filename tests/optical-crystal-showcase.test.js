import test from "node:test";
import assert from "node:assert/strict";
import { Color, Mesh, MeshPhysicalMaterial, PointLight } from "three";
import { createOpticalCrystalShowcase } from "../src/graphics/createOpticalCrystalShowcase.js";
import { configureIdleAutoOrbit } from "../src/graphics/ShowcaseControls.js";

function meshesUnder(root) {
  const meshes = [];
  root.traverse(object => {
    if (object.isMesh) meshes.push(object);
  });
  return meshes;
}

test("optical crystal showcase builds a detailed faceted glass hero", () => {
  const showcase = createOpticalCrystalShowcase();
  const { group } = showcase;
  assert.equal(group.name, "GGE Optical Crystal Showcase");
  assert.equal(group.userData.ggeDemo, "optical-crystal");
  assert.equal(showcase.animatedObject.name, "Optical Crystal — Faceted Spectral Glass");
  assert.deepEqual(showcase.bloomSources.map(source => source.intensity), [0.2, 0.92]);
  assert.deepEqual(
    showcase.bloomSources.map(source => source.object.name),
    ["Optical Crystal — Faceted Spectral Glass", "Cyan Optical Halo"]
  );

  const shell = showcase.animatedObject;
  assert.ok(shell.geometry.isBufferGeometry);
  assert.ok(shell.geometry.getAttribute("position").count >= 12 * 8 * 3);
  assert.ok(shell.geometry.getAttribute("color"));
  assert.ok([...shell.geometry.getAttribute("position").array].every(Number.isFinite));
  assert.ok(shell.castShadow);
  assert.ok(shell.receiveShadow);
  assert.ok(shell.material instanceof MeshPhysicalMaterial);
  assert.equal(shell.material.transmission, 0.985);
  assert.equal(shell.material.ior, 1.52);
  assert.equal(shell.material.dispersion, 0.075);
  assert.equal(shell.material.iridescence, 0.82);
  assert.equal(shell.material.clearcoat, 1);
  assert.equal(shell.material.side, 2);

  const materials = meshesUnder(group).map(mesh => mesh.material);
  assert.ok(materials.some(material => material instanceof MeshPhysicalMaterial && material.transmission > 0.98));
  assert.ok(materials.some(material => material.emissiveIntensity >= 3));
  assert.equal(group.children.filter(object => object instanceof PointLight).length, 3);
  showcase.dispose();
});

test("optical crystal animation is time-based and deterministic", () => {
  const showcase = createOpticalCrystalShowcase();
  const shell = showcase.animatedObject;
  const shard = showcase.group.getObjectByName("Inner Optical Shard");
  showcase.update(1 / 60, 10);
  const first = [shell.rotation.y, shell.rotation.z, shard.rotation.x, shard.rotation.y];
  showcase.update(1 / 60, 10);
  const repeated = [shell.rotation.y, shell.rotation.z, shard.rotation.x, shard.rotation.y];
  assert.deepEqual(repeated, first);
  showcase.update(1 / 60, 20);
  assert.notDeepEqual(
    [shell.rotation.y, shell.rotation.z, shard.rotation.x, shard.rotation.y],
    first
  );
  showcase.dispose();
});

test("WebGL can inject its own physical material implementation", () => {
  const received = [];
  const showcase = createOpticalCrystalShowcase({
    createPhysicalMaterial(options) {
      received.push(options);
      return new MeshPhysicalMaterial({
        color: new Color(0xffffff),
        metalness: options.metalness,
        roughness: options.roughness,
        transmission: options.transmission,
        thickness: options.thickness,
        ior: options.ior,
        dispersion: options.dispersion,
        iridescence: options.iridescence,
        clearcoat: options.clearcoat
      });
    }
  });
  assert.equal(received.length, 2);
  assert.ok(received.every(options => options.transmission > 0.98));
  assert.equal(showcase.animatedObject.material.transmission, 0.985);
  showcase.dispose();
});

test("optical crystal auxiliary texture disposal is idempotent", () => {
  const showcase = createOpticalCrystalShowcase();
  const texture = showcase.group.getObjectByName("Soft Cyan Ground Light").material.map;
  const originalDispose = texture.dispose.bind(texture);
  let disposeCount = 0;
  texture.dispose = () => {
    disposeCount += 1;
    originalDispose();
  };
  assert.doesNotThrow(() => showcase.dispose());
  assert.doesNotThrow(() => showcase.dispose());
  assert.equal(disposeCount, 1);
});

test("idle auto-orbit pauses on input and removes its listeners on disposal", () => {
  const listeners = new Map();
  let disposeCount = 0;
  const controls = {
    autoRotate: true,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispose() { disposeCount += 1; }
  };
  configureIdleAutoOrbit(controls);
  for (const listener of listeners.get("start")) listener();
  assert.equal(controls.autoRotate, false);
  for (const listener of listeners.get("end")) listener();
  controls.dispose();
  controls.dispose();
  assert.equal(disposeCount, 1);
  assert.equal(listeners.get("start").size, 0);
  assert.equal(listeners.get("end").size, 0);
});

