import { BufferAttribute, BufferGeometry, Group, Mesh } from "three";

const EDGE_NAMES = Object.freeze(["north", "south", "west", "east"]);

function validateTile(tile, resolution) {
  if (!tile || ![tile.x, tile.z, tile.tileSize].every(Number.isFinite)) {
    throw new TypeError("Terrain tile requires finite x, z and tileSize values.");
  }
  if (tile.tileSize <= 0) throw new RangeError("Terrain tileSize must be positive.");
  const segments = resolution ?? tile.resolution ?? 16;
  if (!Number.isInteger(segments) || segments < 2 || segments > 512) {
    throw new RangeError("Terrain tile resolution must be an integer from 2 to 512.");
  }
  return segments;
}

function edgeTopIndices(name, segments, rowStride) {
  const indices = [];
  if (name === "north") {
    for (let x = 0; x <= segments; x += 1) indices.push(x);
  } else if (name === "south") {
    for (let x = 0; x <= segments; x += 1) indices.push(segments * rowStride + x);
  } else if (name === "west") {
    for (let z = 0; z <= segments; z += 1) indices.push(z * rowStride);
  } else {
    for (let z = 0; z <= segments; z += 1) indices.push(z * rowStride + segments);
  }
  return indices;
}

function appendSkirt(name, topIndices, positions, uvs, indices, cursor, skirtDepth) {
  const count = topIndices.length;
  const skirtTop = cursor;
  const skirtBottom = cursor + count;

  for (let index = 0; index < count; index += 1) {
    const source = topIndices[index];
    const sourceOffset = source * 3;
    const sourceUVOffset = source * 2;
    const x = positions[sourceOffset];
    const y = positions[sourceOffset + 1];
    const z = positions[sourceOffset + 2];
    const u = uvs[sourceUVOffset];
    const v = uvs[sourceUVOffset + 1];

    positions.push(x, y, z);
    positions.push(x, y - skirtDepth, z);
    uvs.push(u, v, u, v);
  }

  const forward = name === "north" || name === "east";
  for (let segment = 0; segment < count - 1; segment += 1) {
    const topA = skirtTop + segment;
    const topB = topA + 1;
    const bottomA = skirtBottom + segment;
    const bottomB = bottomA + 1;
    if (forward) {
      indices.push(topA, topB, bottomA, topB, bottomB, bottomA);
    } else {
      indices.push(topA, bottomA, topB, topB, bottomA, bottomB);
    }
  }
  return cursor + count * 2;
}

export function createTerrainTileGeometry(tile, {
  resolution = tile?.resolution ?? 16,
  heightAt = () => 0,
  skirtDepth = null
} = {}) {
  const segments = validateTile(tile, resolution);
  if (typeof heightAt !== "function") throw new TypeError("Terrain heightAt must be a function.");
  const effectiveSkirtDepth = skirtDepth ?? Math.max(tile.tileSize * 0.1, tile.tileSize / segments);
  if (!Number.isFinite(effectiveSkirtDepth) || effectiveSkirtDepth <= 0) {
    throw new RangeError("Terrain skirtDepth must be finite and positive.");
  }

  const rowStride = segments + 1;
  const surfaceVertexCount = rowStride * rowStride;
  const edgeVertexCount = rowStride;
  const expectedVertexCount = surfaceVertexCount + EDGE_NAMES.length * edgeVertexCount * 2;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let z = 0; z <= segments; z += 1) {
    const v = z / segments;
    const worldZ = tile.z + v * tile.tileSize;
    for (let x = 0; x <= segments; x += 1) {
      const u = x / segments;
      const worldX = tile.x + u * tile.tileSize;
      const height = heightAt(worldX, worldZ, tile);
      if (!Number.isFinite(height)) throw new TypeError("Terrain heightAt returned a non-finite height.");
      positions.push(worldX, height, worldZ);
      uvs.push(u, v);
    }
  }

  for (let z = 0; z < segments; z += 1) {
    for (let x = 0; x < segments; x += 1) {
      const a = z * rowStride + x;
      const b = a + 1;
      const c = a + rowStride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  let cursor = surfaceVertexCount;
  for (const edgeName of EDGE_NAMES) {
    cursor = appendSkirt(
      edgeName,
      edgeTopIndices(edgeName, segments, rowStride),
      positions,
      uvs,
      indices,
      cursor,
      effectiveSkirtDepth
    );
  }

  if (positions.length / 3 !== expectedVertexCount || cursor !== expectedVertexCount) {
    throw new Error("Terrain tile vertex allocation did not match the generated mesh.");
  }

  const IndexArray = expectedVertexCount > 65535 ? Uint32Array : Uint16Array;
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geometry.setIndex(new BufferAttribute(new IndexArray(indices), 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.terrainTile = Object.freeze({
    x: tile.x,
    z: tile.z,
    tileSize: tile.tileSize,
    resolution: segments,
    skirtDepth: effectiveSkirtDepth,
    surfaceVertexCount,
    vertexCount: expectedVertexCount,
    triangleCount: indices.length / 3
  });
  return geometry;
}

export function createTerrainClipmapGroup(tiles, material, options = {}) {
  if (!Array.isArray(tiles)) throw new TypeError("Terrain clipmap tiles must be an array.");
  if (!material?.isMaterial) throw new TypeError("Terrain clipmap requires a Three.js material.");
  const group = new Group();
  group.name = "GGE Terrain Clipmap";
  for (let index = 0; index < tiles.length; index += 1) {
    const geometry = createTerrainTileGeometry(tiles[index], options);
    const mesh = new Mesh(geometry, material);
    mesh.name = `GGE Terrain LOD ${tiles[index].lod ?? 0} Tile ${index}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  group.userData.tileCount = tiles.length;
  return group;
}
