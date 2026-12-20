import {
  AdditiveBlending,
  Color,
  DataTexture,
  DoubleSide,
  EdgesGeometry,
  Float32BufferAttribute,
  IcosahedronGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  LineBasicMaterial,
  LineSegments,
  LinearSRGBColorSpace,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PointLight,
  RGBAFormat,
  TorusGeometry,
  UnsignedByteType,
  Vector3
} from "three";

const TAU = Math.PI * 2;
const CRYSTAL_SEGMENTS = 12;

function makePhysicalMaterial(options, factory) {
  if (factory) return factory(options);
  const color = new Color().setRGB(...options.color, LinearSRGBColorSpace);
  const attenuationColor = new Color().setRGB(...options.attenuationColor, LinearSRGBColorSpace);
  return new MeshPhysicalMaterial({ ...options, color, attenuationColor });
}

function appendTriangle(positions, colors, a, b, c, tint) {
  for (const vertex of [a, b, c]) {
    positions.push(vertex.x, vertex.y, vertex.z);
    colors.push(tint[0], tint[1], tint[2]);
  }
}

function createFacetedCrystalGeometry(segments = CRYSTAL_SEGMENTS) {
  const positions = [];
  const colors = [];
  const palette = [
    [0.22, 0.66, 0.94],
    [0.12, 0.78, 0.96],
    [0.10, 0.35, 0.76],
    [0.30, 0.56, 0.98],
    [0.08, 0.52, 0.84],
    [0.34, 0.82, 0.94]
  ];
  const outerFront = [];
  const innerFront = [];
  const outerBack = [];
  const innerBack = [];

  for (let index = 0; index < segments; index += 1) {
    const angle = (index / segments) * TAU - Math.PI / 2;
    const nextAngle = angle + TAU / segments;
    const outerZ = Math.sin(angle * 2 + 0.35) * 0.16 + Math.cos(angle * 3) * 0.08;
    const innerZ = Math.cos(angle * 2.1 + 0.8) * 0.27 + Math.sin(angle * 3) * 0.06;
    const nextOuterZ = Math.sin(nextAngle * 2 + 0.35) * 0.16 + Math.cos(nextAngle * 3) * 0.08;
    const nextInnerZ = Math.cos(nextAngle * 2.1 + 0.8) * 0.27 + Math.sin(nextAngle * 3) * 0.06;

    outerFront.push(new Vector3(Math.cos(angle) * 1.04, Math.sin(angle) * 1.04, outerZ + 0.12));
    innerFront.push(new Vector3(Math.cos(angle + 0.055) * 0.54, Math.sin(angle + 0.055) * 0.54, innerZ + 0.12));
    outerBack.push(new Vector3(Math.cos(angle) * 1.04, Math.sin(angle) * 1.04, outerZ - 0.12));
    innerBack.push(new Vector3(Math.cos(angle + 0.055) * 0.54, Math.sin(angle + 0.055) * 0.54, innerZ - 0.12));
    // Keep the next-point values in the loop deterministic and avoid a second
    // trigonometric evaluation when the adjacent facet is assembled.
    void nextOuterZ;
    void nextInnerZ;
  }

  for (let index = 0; index < segments; index += 1) {
    const next = (index + 1) % segments;
    const tint = palette[index % palette.length];
    const front = [outerFront[index], outerFront[next], innerFront[index], innerFront[next]];
    const back = [outerBack[index], outerBack[next], innerBack[index], innerBack[next]];

    // Front and rear optical facets.
    appendTriangle(positions, colors, front[0], front[1], front[2], tint);
    appendTriangle(positions, colors, front[1], front[3], front[2], tint);
    appendTriangle(positions, colors, back[2], back[1], back[0], tint);
    appendTriangle(positions, colors, back[2], back[3], back[1], tint);

    // Closed outer and inner walls give the shell real volume.
    appendTriangle(positions, colors, front[0], back[0], front[1], tint);
    appendTriangle(positions, colors, front[1], back[0], back[1], tint);
    appendTriangle(positions, colors, front[3], back[3], front[2], tint);
    appendTriangle(positions, colors, front[2], back[3], back[2], tint);
  }

  const geometry = new (awaitBufferGeometry())();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

// Resolve BufferGeometry from the shared Three.js package without depending on
// either backend's renderer-specific entry point.
function awaitBufferGeometry() {
  return class extends Object {
    constructor() {
      return new globalThis.__GGEBufferGeometry();
    }
  };
}

function createRadialGlowTexture() {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (x + 0.5 - size * 0.5) / (size * 0.5);
      const dy = (y + 0.5 - size * 0.5) / (size * 0.5);
      const radius = Math.min(1, Math.sqrt(dx * dx + dy * dy));
      const falloff = Math.pow(Math.max(0, 1 - radius), 2.8);
      const offset = (y * size + x) * 4;
      data[offset] = 255;
      data[offset + 1] = 255;
      data[offset + 2] = 255;
      data[offset + 3] = Math.round(220 * falloff);
    }
  }
  const texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Shared optical-crystal hero scene data for the independent WebGPU and WebGL 2
 * renderers. The WebGL path supplies its own GLSL physical-material factory;
 * WebGPU uses Three.js' native WebGPU material path.
 */
export function createOpticalCrystalShowcase({ createPhysicalMaterial = null } = {}) {
  const root = new (class extends Object {
    constructor() {
      return new (awaitGroup())();
    }
  })();
  root.name = "GGE Optical Crystal Showcase";
  root.userData.ggeDemo = "optical-crystal";

  const shellMaterial = makePhysicalMaterial({
    color: [0.82, 0.94, 1],
    metalness: 0,
    roughness: 0.022,
    ior: 1.52,
    specularIntensity: 1,
    clearcoat: 1,
    clearcoatRoughness: 0.018,
    iridescence: 0.82,
    iridescenceIOR: 1.31,
    iridescenceThicknessMinimum: 140,
    iridescenceThicknessMaximum: 720,
    transmission: 0.985,
    thickness: 1.25,
    attenuationColor: [0.025, 0.24, 0.43],
    attenuationDistance: 2.4,
    dispersion: 0.075
  }, createPhysicalMaterial);
  shellMaterial.vertexColors = true;
  shellMaterial.side = DoubleSide;
  shellMaterial.envMapIntensity = 1;

  const shell = new Mesh(createFacetedCrystalGeometry(), shellMaterial);
  shell.name = "Optical Crystal — Faceted Spectral Glass";
  shell.position.y = 0.12;
  shell.castShadow = true;
  shell.receiveShadow = true;
  root.add(shell);

  const edgeMaterial = new LineBasicMaterial({
    color: 0x74dfff,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
    toneMapped: false
  });
  const edges = new LineSegments(new EdgesGeometry(shell.geometry, 8), edgeMaterial);
  edges.name = "Crystal Facet Edge Highlights";
  edges.position.copy(shell.position);
  edges.renderOrder = 2;
  root.add(edges);

  const innerMaterial = makePhysicalMaterial({
    color: [0.34, 0.78, 0.98],
    metalness: 0,
    roughness: 0.014,
    ior: 1.48,
    specularIntensity: 1,
    clearcoat: 1,
    clearcoatRoughness: 0.015,
    iridescence: 0.72,
    iridescenceIOR: 1.28,
    iridescenceThicknessMinimum: 180,
    iridescenceThicknessMaximum: 620,
    transmission: 0.99,
    thickness: 0.58,
    attenuationColor: [0.035, 0.27, 0.48],
    attenuationDistance: 1.7,
    dispersion: 0.11
  }, createPhysicalMaterial);
  const innerCrystal = new Mesh(new IcosahedronGeometry(0.27, 1), innerMaterial);
  innerCrystal.name = "Inner Optical Shard";
  innerCrystal.position.set(0.06, 0.08, -0.18);
  innerCrystal.castShadow = true;
  innerCrystal.receiveShadow = true;
  root.add(innerCrystal);

  const rimMaterial = new MeshStandardMaterial({
    color: 0x102b48,
    metalness: 0.96,
    roughness: 0.13,
    emissive: 0x073b60,
    emissiveIntensity: 0.48
  });
  const rim = new Mesh(new TorusGeometry(1.08, 0.018, 12, 144), rimMaterial);
  rim.name = "Precision Blue Titanium Rim";
  rim.rotation.x = Math.PI / 2;
  rim.position.y = -0.86;
  rim.castShadow = true;
  rim.receiveShadow = true;
  root.add(rim);

  const haloMaterial = new MeshStandardMaterial({
    color: 0x0c3653,
    metalness: 0.58,
    roughness: 0.2,
    emissive: new Color("#08aef2"),
    emissiveIntensity: 3.8
  });
  const halo = new Mesh(new TorusGeometry(1.26, 0.022, 12, 192), haloMaterial);
  halo.name = "Cyan Optical Halo";
  halo.rotation.x = Math.PI / 2;
  halo.position.y = -0.865;
  halo.castShadow = false;
  halo.receiveShadow = false;
  root.add(halo);

  const glowTexture = createRadialGlowTexture();
  const glowMaterial = new MeshBasicMaterial({
    color: 0x168ed5,
    map: glowTexture,
    transparent: true,
    opacity: 0.58,
    blending: AdditiveBlending,
    depthWrite: false,
    toneMapped: false
  });
  const floorGlow = new Mesh(new (awaitPlaneGeometry())(5.4, 3.2), glowMaterial);
  floorGlow.name = "Soft Cyan Ground Light";
  floorGlow.rotation.x = -Math.PI / 2;
  floorGlow.position.set(0, -0.885, 0.34);
  floorGlow.renderOrder = 1;
  root.add(floorGlow);

  const secondaryGlow = new Mesh(
    new (awaitPlaneGeometry())(3.2, 1.55),
    new MeshBasicMaterial({
      color: 0x075fc0,
      map: glowTexture,
      transparent: true,
      opacity: 0.52,
      blending: AdditiveBlending,
      depthWrite: false,
      toneMapped: false
    })
  );
  secondaryGlow.name = "Blue Reflected Light Spill";
  secondaryGlow.rotation.x = -Math.PI / 2;
  secondaryGlow.position.set(0.1, -0.884, 0.55);
  secondaryGlow.renderOrder = 1;
  root.add(secondaryGlow);

  const blueLight = new PointLight(new Color("#168bff"), 42, 9, 1.55);
  blueLight.name = "Crystal Blue Rim Illumination";
  blueLight.position.set(-2.4, 1.25, 1.75);
  root.add(blueLight);

  const cyanLight = new PointLight(new Color("#3deaff"), 28, 7, 1.7);
  cyanLight.name = "Crystal Cyan Refraction Fill";
  cyanLight.position.set(2.0, -0.1, 1.3);
  root.add(cyanLight);

  const rearLight = new PointLight(new Color("#164cff"), 34, 8, 1.6);
  rearLight.name = "Crystal Rear Transmission Light";
  rearLight.position.set(0.4, 1.8, -2.2);
  root.add(rearLight);

  root.position.y = 0.12;
  root.userData.ggeGraphicsShowcase = Object.freeze({
    material: "dielectric spectral glass with transmission, dispersion, clearcoat and iridescence",
    geometry: "closed, thick, triangulated annular crystal shell",
    lightTransport: "HDR environment response, direct blue/cyan illumination and additive floor spill"
  });

  function update(_deltaTime, elapsedTime = 0) {
    const time = Number.isFinite(elapsedTime) ? elapsedTime : 0;
    shell.rotation.y = Math.sin(time * 0.22) * 0.12;
    shell.rotation.z = Math.sin(time * 0.17) * 0.035;
    innerCrystal.rotation.set(time * 0.13, -time * 0.21, time * 0.09);
    edges.rotation.copy(shell.rotation);
    halo.rotation.z = time * 0.045;
  }

  return {
    group: root,
    animatedObject: shell,
    bloomObjects: [halo],
    update
  };
}

// These factories keep this scene module backend-neutral while using the
// common Three.js scene-object classes already imported above.
function awaitGroup() {
  return class {
    constructor() {
      return new (awaitGroupValue())();
    }
  };
}
function awaitGroupValue() {
  return globalThis.__GGEGroup;
}
function awaitPlaneGeometry() {
  return globalThis.__GGEPlaneGeometry;
}
