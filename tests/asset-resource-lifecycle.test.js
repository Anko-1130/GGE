import test from "node:test";
import assert from "node:assert/strict";
import { BufferGeometry, Group, Mesh, MeshStandardMaterial, Scene, Texture } from "three";
import { releaseAssetResources } from "../src/editor/AssetResourceLifecycle.js";

test("asset disposal preserves geometry and materials still shared by cloned scene objects", () => {
  const scene = new Scene();
  const geometry = new BufferGeometry();
  const material = new MeshStandardMaterial();
  const original = new Mesh(geometry, material);
  const clone = original.clone();
  scene.add(original, clone);
  const sourceAsset = { type: "MODEL", object: original, url: null };
  const cloneAsset = { type: "MODEL", object: clone, url: null };
  const assets = [sourceAsset, cloneAsset];
  let geometryDisposals = 0;
  let materialDisposals = 0;
  geometry.addEventListener("dispose", () => geometryDisposals++);
  material.addEventListener("dispose", () => materialDisposals++);

  releaseAssetResources(sourceAsset, { sceneRoots: [scene], assets });
  assert.equal(geometryDisposals, 0);
  assert.equal(materialDisposals, 0);
  assert.equal(clone.parent, scene);

  releaseAssetResources(cloneAsset, { sceneRoots: [scene], assets });
  assert.equal(geometryDisposals, 1);
  assert.equal(materialDisposals, 1);
  assert.equal(scene.children.length, 0);
});

test("asset disposal clears and releases an imported texture only after scene references are removed", () => {
  const scene = new Scene();
  const texture = new Texture();
  const material = new MeshStandardMaterial({ map: texture });
  scene.add(new Mesh(new BufferGeometry(), material));
  const textureAsset = { type: "TEXTURE", texture, url: "blob:test-url" };
  const assets = [textureAsset];
  let textureDisposals = 0;
  let revoked = null;
  texture.addEventListener("dispose", () => textureDisposals++);

  const result = releaseAssetResources(textureAsset, {
    sceneRoots: [scene],
    assets,
    revokeObjectURL: url => { revoked = url; }
  });

  assert.equal(material.map, null);
  assert.equal(textureDisposals, 1);
  assert.equal(revoked, "blob:test-url");
  assert.equal(result.textures, 1);
  assert.equal(textureAsset.url, null);
});

test("asset disposal releases unreferenced object resources and reports scene geometry changes", () => {
  const scene = new Scene();
  const root = new Group();
  const geometry = new BufferGeometry();
  const material = new MeshStandardMaterial();
  root.add(new Mesh(geometry, material));
  scene.add(root);
  const asset = { type: "MODEL", object: root, url: null };
  let changes = 0;
  let geometryDisposals = 0;
  geometry.addEventListener("dispose", () => geometryDisposals++);

  const result = releaseAssetResources(asset, {
    sceneRoots: [scene],
    assets: [asset],
    onSceneGeometryChanged: () => changes++
  });

  assert.equal(geometryDisposals, 1);
  assert.equal(result.geometries, 1);
  assert.equal(result.materials, 1);
  assert.equal(changes, 1);
  assert.equal(asset.object, null);
});


test("deleting one shared texture asset preserves maps and GPU texture ownership for another asset", () => {
  const scene = new Scene();
  const texture = new Texture();
  const material = new MeshStandardMaterial({ map: texture });
  const object = new Mesh(new BufferGeometry(), material);
  scene.add(object);
  const first = { type: "TEXTURE", texture, url: null };
  const second = { type: "TEXTURE", texture, url: null };
  const assets = [first, second];
  let disposals = 0;
  texture.addEventListener("dispose", () => disposals++);

  releaseAssetResources(first, { sceneRoots: [scene], assets });

  assert.equal(material.map, texture);
  assert.equal(disposals, 0);
  assert.equal(first.texture, null);
  assert.equal(second.texture, texture);
});
