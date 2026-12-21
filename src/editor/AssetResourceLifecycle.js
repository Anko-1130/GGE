function visitTextures(value, callback, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  if (value.isTexture) {
    callback(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) visitTextures(item, callback, seen);
    return;
  }
  if (Object.getPrototypeOf(value) === Object.prototype) {
    for (const item of Object.values(value)) visitTextures(item, callback, seen);
  }
}

function collectReferences(sceneRoots, assets, excludedAsset) {
  const references = {
    geometries: new Set(),
    materials: new Set(),
    textures: new Set()
  };
  const addRoot = root => root?.traverse?.(object => {
    if (object.geometry) references.geometries.add(object.geometry);
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      references.materials.add(material);
      visitTextures(Object.values(material), texture => references.textures.add(texture));
    }
  });
  for (const root of sceneRoots) addRoot(root);
  for (const asset of assets) {
    if (asset === excludedAsset) continue;
    addRoot(asset.object);
    if (asset.texture) references.textures.add(asset.texture);
  }
  return references;
}

/**
 * Removes an asset's scene object and releases only resources no longer
 * referenced by another scene or asset. This is important because Three.js
 * Object3D.clone() intentionally shares BufferGeometry and Material objects.
 */
export function releaseAssetResources(item, {
  sceneRoots = [],
  assets = [],
  revokeObjectURL = url => globalThis.URL?.revokeObjectURL?.(url),
  onSceneGeometryChanged = () => {}
} = {}) {
  if (!item) return Object.freeze({ geometries: 0, materials: 0, textures: 0 });
  const hadObject = Boolean(item.object);
  item.object?.parent?.remove(item.object);

  const textureUsedByAnotherAsset = item.texture &&
    collectReferences([], assets, item).textures.has(item.texture);
  if (item.texture && !textureUsedByAnotherAsset) {
    for (const root of sceneRoots) {
      root?.traverse?.(object => {
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
          if (material?.map === item.texture) {
            material.map = null;
            material.needsUpdate = true;
          }
        }
      });
    }
  }

  const live = collectReferences(sceneRoots, assets, item);
  const disposedGeometries = new Set();
  const disposedMaterials = new Set();
  const disposedTextures = new Set();

  item.object?.traverse?.(object => {
    const geometry = object.geometry;
    if (geometry && !live.geometries.has(geometry) && !disposedGeometries.has(geometry)) {
      geometry.dispose();
      disposedGeometries.add(geometry);
    }
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      visitTextures(Object.values(material), texture => {
        if (!live.textures.has(texture) && !disposedTextures.has(texture)) {
          texture.dispose();
          disposedTextures.add(texture);
        }
      });
      if (!live.materials.has(material) && !disposedMaterials.has(material)) {
        material.dispose();
        disposedMaterials.add(material);
      }
    }
  });

  if (item.texture && !live.textures.has(item.texture) && !disposedTextures.has(item.texture)) {
    item.texture.dispose();
    disposedTextures.add(item.texture);
  }
  if (item.url) revokeObjectURL(item.url);
  item.object = null;
  item.texture = null;
  item.url = null;
  if (hadObject) onSceneGeometryChanged();

  return Object.freeze({
    geometries: disposedGeometries.size,
    materials: disposedMaterials.size,
    textures: disposedTextures.size
  });
}
