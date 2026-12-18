export function createTerrainClipmap({
  center = [0, 0],
  levels = 5,
  resolution = 8,
  baseTileSize = 8
} = {}) {
  if (!Array.isArray(center) || center.length !== 2 || center.some((value) => !Number.isFinite(value))) {
    throw new TypeError("Terrain clipmap center must be an [x,z] pair.");
  }
  if (!Number.isInteger(levels) || levels < 1 || levels > 12) throw new RangeError("Terrain levels must be from 1 to 12.");
  if (!Number.isInteger(resolution) || resolution < 4 || resolution % 2 !== 0) {
    throw new RangeError("Terrain resolution must be an even integer of at least 4.");
  }
  if (!(baseTileSize > 0) || !Number.isFinite(baseTileSize)) throw new RangeError("Base tile size must be positive.");

  const tiles = [];
  for (let lod = 0; lod < levels; lod += 1) {
    const tileSize = baseTileSize * 2 ** lod;
    const centerX = Math.floor(center[0] / tileSize) * tileSize;
    const centerZ = Math.floor(center[1] / tileSize) * tileSize;
    const radius = resolution / 2;

    for (let z = -radius; z < radius; z += 1) {
      for (let x = -radius; x < radius; x += 1) {
        const holeStart = -Math.floor(resolution / 4);
        const holeEnd = holeStart + resolution / 2;
        if (lod > 0 && x >= holeStart && x < holeEnd && z >= holeStart && z < holeEnd) continue;
        tiles.push(Object.freeze({
          lod, tileSize,
          x: centerX + x * tileSize,
          z: centerZ + z * tileSize,
          resolution
        }));
      }
    }
  }
  return Object.freeze(tiles);
}