import test from "node:test";
import assert from "node:assert/strict";
import { Group, Mesh, MeshPhysicalMaterial, MeshStandardMaterial } from "three";
import { createMaterialLabDemo, disposeMaterialLabDemo } from "../src/graphics/createMaterialLabDemo.js";

test("Material Lab demo is a backend-neutral scene group with representative PBR materials", () => {
  const demo = createMaterialLabDemo();
  assert.ok(demo.isGroup);
  assert.equal(demo.name, "GGE Material Lab Demo");
  assert.equal(demo.userData.ggeDemo, "material-lab");

  const meshes = [];
  demo.traverse((object) => {
    if (object.isMesh) meshes.push(object);
  });
  assert.ok(meshes.length >= 12);
  assert.ok(meshes.every((mesh) => mesh.castShadow && mesh.receiveShadow));
  assert.ok(meshes.some((mesh) => mesh.material instanceof MeshPhysicalMaterial &&
    mesh.material.metalness === 1 && mesh.material.roughness < 0.1));
  assert.ok(meshes.some((mesh) => mesh.material instanceof MeshPhysicalMaterial &&
    mesh.material.transmission > 0.9));
  assert.ok(meshes.some((mesh) => mesh.material instanceof MeshStandardMaterial &&
    mesh.material.emissiveIntensity > 1));
  assert.equal(typeof meshes.find((mesh) => mesh.name.startsWith("Optical Chrome"))?.onBeforeRender, "function");
});

test("Material Lab demo can be removed and releases its owned scene resources", () => {
  const scene = new Group();
  const demo = createMaterialLabDemo();
  scene.add(demo);
  assert.equal(disposeMaterialLabDemo(demo), true);
  assert.equal(demo.parent, null);
  assert.equal(demo.children.length, 0);
  assert.equal(disposeMaterialLabDemo(demo), false);
});

test("Material Lab demo does not dispose unrelated scene objects", () => {
  const scene = new Group();
  const unrelated = new Mesh();
  const demo = createMaterialLabDemo();
  scene.add(unrelated, demo);
  disposeMaterialLabDemo(demo);
  assert.equal(unrelated.parent, scene);
  assert.equal(demo.parent, null);
});
