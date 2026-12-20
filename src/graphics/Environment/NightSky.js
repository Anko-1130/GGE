import {
  AdditiveBlending,
  BackSide,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  Float32BufferAttribute,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  Points,
  PointsMaterial,
  RGBAFormat,
  RepeatWrapping,
  SphereGeometry,
  SRGBColorSpace,
  UnsignedByteType
} from "three";

const SKY_RADIUS = 420;
const NEBULA_WIDTH = 512;
const NEBULA_HEIGHT = 256;
const STAR_COUNT = 42000;
const BRIGHT_STAR_COUNT = 1200;
const SPARKLE_COUNT = 160;
const ROOT_NAME = "GGE Procedural Night Sky";

const STAR_PALETTE = [
  new Color("#a9c9ff"),
  new Color("#d4e2ff"),
  new Color("#f4f5ff"),
  new Color("#fff1d6"),
  new Color("#ffd6ad")
];

function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function smooth(value) {
  return value * value * (3 - 2 * value);
}

function hash2(x, y) {
  let value = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + 41) | 0;
  value ^= value >>> 13;
  value = Math.imul(value, 1274126177);
  value ^= value >>> 16;
  return (value >>> 0) / 4294967295;
}

function noise2(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  const top = a + (b - a) * fx;
  const bottom = c + (d - c) * fx;
  return top + (bottom - top) * fy;
}

function fbm(x, y) {
  let value = 0;
  let amplitude = 0.52;
  let total = 0;
  for (let octave = 0; octave < 5; octave += 1) {
    value += noise2(x, y) * amplitude;
    total += amplitude;
    x = x * 2.03 + 17.1;
    y = y * 2.01 - 9.7;
    amplitude *= 0.5;
  }
  return value / total;
}

function createNebulaTexture() {
  const pixels = new Uint8Array(NEBULA_WIDTH * NEBULA_HEIGHT * 4);
  for (let y = 0; y < NEBULA_HEIGHT; y += 1) {
    const latitude = ((y + 0.5) / NEBULA_HEIGHT - 0.5) * Math.PI;
    for (let x = 0; x < NEBULA_WIDTH; x += 1) {
      const u = (x + 0.5) / NEBULA_WIDTH;
      const longitude = u * Math.PI * 2;
      const center = 0.045 + Math.sin(longitude * 1.7 + 0.4) * 0.105 +
        Math.sin(longitude * 3.4 - 1.2) * 0.027;
      const width = 0.12 + fbm(u * 5.2 + 2, y / NEBULA_HEIGHT * 4.1 + 8) * 0.12;
      const distance = Math.abs(latitude - center);
      const band = Math.exp(-(distance * distance) / (2 * width * width));
      const broadCloud = fbm(u * 8.5 + 12, y / NEBULA_HEIGHT * 6.2 + 4);
      const fineCloud = fbm(u * 23.0 + 5, y / NEBULA_HEIGHT * 17.0 + 19);
      const dust = smooth(Math.max(0, Math.min(1, (broadCloud * 0.72 + fineCloud * 0.45 - 0.30) * 2.2)));
      const wisps = Math.max(0, (broadCloud * 0.67 + fineCloud * 0.58 - 0.36));
      const density = Math.max(0, Math.min(1, band * (0.14 + dust * 0.42 + wisps * 0.34)));
      const warm = Math.max(0, Math.min(1, fbm(u * 11 + 34, y / NEBULA_HEIGHT * 8 + 2) - 0.54));
      const glow = density * density * 1.8 + density * 0.18;
      const offset = (y * NEBULA_WIDTH + x) * 4;
      pixels[offset] = Math.min(255, Math.round((8 + 38 * glow + 20 * warm * density)));
      pixels[offset + 1] = Math.min(255, Math.round((10 + 43 * glow + 5 * warm * density)));
      pixels[offset + 2] = Math.min(255, Math.round((24 + 92 * glow + 38 * density)));
      pixels[offset + 3] = 255;
    }
  }

  const texture = new DataTexture(
    pixels,
    NEBULA_WIDTH,
    NEBULA_HEIGHT,
    RGBAFormat,
    UnsignedByteType
  );
  texture.name = "GGE Deep-Sky Nebula Field";
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

function sampleDirection(random, galactic = false) {
  const longitude = random() * Math.PI * 2;
  let y = random() * 2 - 1;
  if (galactic) {
    const center = 0.045 + Math.sin(longitude * 1.7 + 0.4) * 0.105 +
      Math.sin(longitude * 3.4 - 1.2) * 0.027;
    y = Math.max(-0.98, Math.min(0.98, center + (random() + random() + random() - 1.5) * 0.18));
  }
  const ring = Math.sqrt(Math.max(0, 1 - y * y));
  return [
    Math.cos(longitude) * ring * SKY_RADIUS * 0.975,
    y * SKY_RADIUS * 0.975,
    Math.sin(longitude) * ring * SKY_RADIUS * 0.975
  ];
}

function createStarGeometry(count, seed, { galacticRatio = 0.3, brightness = 1 } = {}) {
  const random = createRandom(seed);
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  for (let index = 0; index < count; index += 1) {
    const position = sampleDirection(random, random() < galacticRatio);
    const palette = STAR_PALETTE[Math.min(STAR_PALETTE.length - 1, Math.floor(random() * STAR_PALETTE.length))];
    const intensity = brightness * (0.48 + random() * 0.72);
    const offset = index * 3;
    positions[offset] = position[0];
    positions[offset + 1] = position[1];
    positions[offset + 2] = position[2];
    colors[offset] = palette.r * intensity;
    colors[offset + 1] = palette.g * intensity;
    colors[offset + 2] = palette.b * intensity;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  geometry.computeBoundingSphere();
  return geometry;
}

function anchorToCamera(object, camera) {
  object.position.copy(camera.position);
  object.updateMatrix();
  object.matrixWorld.copy(object.matrix);
  object.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld);
  object.normalMatrix.getNormalMatrix(object.modelViewMatrix);
}

function createSkyTemplate() {
  const root = new Group();
  root.name = ROOT_NAME;
  root.userData.ggeEnvironment = true;
  root.matrixAutoUpdate = false;
  root.matrix.identity();
  root.matrixWorld.identity();

  const nebula = new Mesh(
    new SphereGeometry(SKY_RADIUS, 96, 64),
    new MeshBasicMaterial({
      map: createNebulaTexture(),
      side: BackSide,
      depthTest: true,
      depthWrite: false,
      toneMapped: false
    })
  );
  nebula.name = "GGE Milky Way Nebula";
  nebula.frustumCulled = false;
  nebula.renderOrder = -10000;
  nebula.userData.ggeEnvironment = true;
  nebula.onBeforeRender = (_renderer, _scene, camera) => anchorToCamera(nebula, camera);
  root.add(nebula);

  const stars = new Points(
    createStarGeometry(STAR_COUNT, 0x51a7e11, { galacticRatio: 0.34, brightness: 0.9 }),
    new PointsMaterial({
      size: 1.05,
      sizeAttenuation: false,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      blending: AdditiveBlending,
      depthTest: true,
      depthWrite: false,
      toneMapped: false
    })
  );
  stars.name = "GGE Deep-Sky Starfield";
  stars.frustumCulled = false;
  stars.renderOrder = -9998;
  stars.userData.ggeEnvironment = true;
  stars.onBeforeRender = (_renderer, _scene, camera) => anchorToCamera(stars, camera);
  root.add(stars);

  const brightStars = new Points(
    createStarGeometry(BRIGHT_STAR_COUNT, 0x7f4a2d9, { galacticRatio: 0.42, brightness: 1.8 }),
    new PointsMaterial({
      size: 1.8,
      sizeAttenuation: false,
      vertexColors: true,
      transparent: true,
      opacity: 0.96,
      blending: AdditiveBlending,
      depthTest: true,
      depthWrite: false,
      toneMapped: false
    })
  );
  brightStars.name = "GGE Luminous Stars";
  brightStars.frustumCulled = false;
  brightStars.renderOrder = -9997;
  brightStars.userData.ggeEnvironment = true;
  brightStars.onBeforeRender = (_renderer, _scene, camera) => anchorToCamera(brightStars, camera);
  root.add(brightStars);

  const sparkleStars = new Points(
    createStarGeometry(SPARKLE_COUNT, 0x3d8c7b1, { galacticRatio: 0.48, brightness: 2.6 }),
    new PointsMaterial({
      size: 2.8,
      sizeAttenuation: false,
      vertexColors: true,
      transparent: true,
      opacity: 1,
      blending: AdditiveBlending,
      depthTest: true,
      depthWrite: false,
      toneMapped: false
    })
  );
  sparkleStars.name = "GGE Brilliant Stars";
  sparkleStars.frustumCulled = false;
  sparkleStars.renderOrder = -9996;
  sparkleStars.userData.ggeEnvironment = true;
  sparkleStars.onBeforeRender = (_renderer, _scene, camera) => anchorToCamera(sparkleStars, camera);
  root.add(sparkleStars);

  return root;
}


let sharedSkyTemplate = null;

// Scene documents share immutable GPU assets. Only lightweight Object3D
// wrappers are cloned, avoiding repeated nebula synthesis and 43k-star buffers.
function createSkyRoot() {
  if (!sharedSkyTemplate) sharedSkyTemplate = createSkyTemplate();
  const root = sharedSkyTemplate.clone(true);
  root.traverse(object => {
    if (!object.isMesh && !object.isPoints) return;
    object.onBeforeRender = (_renderer, _scene, camera) => anchorToCamera(object, camera);
  });
  return root;
}

export function ensureNightSky(scene) {
  if (!scene?.isScene) throw new TypeError("Night sky requires a Three.js Scene.");
  scene.userData.ggeNightSkyEnabled = true;
  scene.background = new Color("#020307");
  for (const legacy of scene.children.filter(object =>
    object.userData?.ggeEnvironment && object.name === "GGE Night Sky"
  )) {
    scene.remove(legacy);
    legacy.geometry?.dispose?.();
    for (const material of Array.isArray(legacy.material) ? legacy.material : [legacy.material]) {
      material?.dispose?.();
    }
  }
  let sky = scene.children.find(object => object.userData?.ggeEnvironment && object.name === ROOT_NAME);
  if (!sky) {
    sky = createSkyRoot();
    scene.add(sky);
  }
  return sky;
}
