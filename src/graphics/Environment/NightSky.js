import { BufferGeometry, Float32BufferAttribute, Points, PointsMaterial, Color } from "three";

const STAR_COUNT = 1800;
const SKY_RADIUS = 420;
const SKY_COLOR = new Color("#f2f3f5");

function createStarField() {
  const positions = new Float32Array(STAR_COUNT * 3);
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let index = 0; index < STAR_COUNT; index += 1) {
    const y = 1 - (index / (STAR_COUNT - 1)) * 2;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const angle = goldenAngle * index;
    const offset = index * 3;
    positions[offset] = Math.cos(angle) * ring * SKY_RADIUS;
    positions[offset + 1] = y * SKY_RADIUS;
    positions[offset + 2] = Math.sin(angle) * ring * SKY_RADIUS;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  const material = new PointsMaterial({
    color: SKY_COLOR, size: 1.35, sizeAttenuation: false,
    transparent: true, opacity: 0.9, depthWrite: false, fog: false, toneMapped: false
  });
  const stars = new Points(geometry, material);
  stars.name = "GGE Night Sky";
  stars.frustumCulled = false;
  stars.renderOrder = -1000;
  stars.userData.ggeEnvironment = true;
  return stars;
}

export function ensureNightSky(scene) {
  if (!scene?.isScene) throw new TypeError("Night sky requires a Three.js Scene.");
  scene.background = new Color("#020307");
  let stars = scene.children.find(object => object.userData?.ggeEnvironment && object.name === "GGE Night Sky");
  if (!stars) {
    stars = createStarField();
    scene.add(stars);
  }
  return stars;
}
