import { CylinderGeometry, ExtrudeGeometry, Shape } from "three/webgpu";

function validateCrystalOptions(options = {}) {
  const arms = options.arms ?? 6;
  const radius = options.radius ?? 1;
  const thickness = options.thickness ?? 0.035;
  const branchLength = options.branchLength ?? 0.19;
  if (arms !== 6) throw new RangeError("Hexagonal snow crystals require exactly six primary arms.");
  for (const [name, value, minimum, maximum] of [
    ["radius", radius, 0.05, 20],
    ["thickness", thickness, 0.001, 2],
    ["branchLength", branchLength, 0, 0.6]
  ]) {
    if (!Number.isFinite(value) || value < minimum || value > maximum) {
      throw new RangeError(name + " must be finite and in [" + minimum + ", " + maximum + "].");
    }
  }
  return { arms, radius, thickness, branchLength };
}

/** Procedural six-fold dendritic plate with bevelled crystal facets. */
export function createSnowCrystalGeometry(options = {}) {
  const { radius, thickness, branchLength } = validateCrystalOptions(options);
  const coreRadius = radius * 0.105;
  const armWidth = 0.095;
  const branchAngle = 0.31;
  const branchWidth = 0.052;
  const points = 6 * 72;
  const outline = new Shape();
  for (let index = 0; index < points; index += 1) {
    const angle = index / points * Math.PI * 2;
    const nearestArm = Math.round(angle / (Math.PI / 3)) * (Math.PI / 3);
    let delta = angle - nearestArm;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    const side = Math.abs(delta);
    const arm = Math.exp(-((delta / armWidth) ** 2) * 0.5) * radius * 0.88;
    const branch = Math.exp(-(((side - branchAngle) / branchWidth) ** 2) * 0.5) *
      branchLength * radius;
    const secondary = Math.exp(-(((side - branchAngle * 1.72) / (branchWidth * 0.72)) ** 2) * 0.5) *
      branchLength * radius * 0.42;
    const radial = coreRadius + arm + branch + secondary;
    const x = Math.cos(angle) * radial;
    const y = Math.sin(angle) * radial;
    if (index === 0) outline.moveTo(x, y);
    else outline.lineTo(x, y);
  }
  outline.closePath();
  const geometry = new ExtrudeGeometry(outline, {
    depth: thickness,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: thickness * 0.22,
    bevelThickness: thickness * 0.18,
    curveSegments: 1
  });
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.ggeCrystal = Object.freeze({
    type: "sixfold-dendritic-snow-crystal",
    arms: 6,
    radius,
    thickness,
    branchLength
  });
  return geometry;
}

/** Hexagonal ice prism with a six-sided optical column and tapered end facets. */
export function createIceCrystalGeometry(options = {}) {
  const radius = options.radius ?? 0.34;
  const height = options.height ?? 1.8;
  const topScale = options.topScale ?? 0.82;
  if (!Number.isFinite(radius) || radius <= 0 || radius > 20 ||
      !Number.isFinite(height) || height <= 0 || height > 100 ||
      !Number.isFinite(topScale) || topScale < 0.2 || topScale > 1) {
    throw new RangeError("Ice crystal radius, height and topScale are outside their physical ranges.");
  }
  const geometry = new CylinderGeometry(radius * topScale, radius, height, 6, 1, false);
  geometry.rotateY(Math.PI / 6);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  geometry.userData.ggeCrystal = Object.freeze({
    type: "hexagonal-ice-prism",
    sides: 6,
    radius,
    height,
    topScale
  });
  return geometry;
}
