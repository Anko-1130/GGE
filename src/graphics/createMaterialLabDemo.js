import {
  Color,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PointLight,
  SphereGeometry,
  TorusGeometry,
  TorusKnotGeometry
} from "three";

function addPedestal(parent, x, z, radius, material) {
  const base = new Mesh(
    new CylinderGeometry(radius, radius * 1.06, 0.16, 64, 1),
    material
  );
  base.name = "Display Pedestal";
  base.position.set(x, -0.81, z);
  base.castShadow = true;
  base.receiveShadow = true;
  parent.add(base);

  const trim = new Mesh(
    new TorusGeometry(radius * 0.94, 0.018, 12, 96),
    new MeshStandardMaterial({ color: 0x8ba8c9, metalness: 0.92, roughness: 0.2 })
  );
  trim.name = "Pedestal Inlay";
  trim.rotation.x = Math.PI / 2;
  trim.position.set(x, -0.72, z);
  trim.castShadow = true;
  trim.receiveShadow = true;
  parent.add(trim);
}

function addDisplayMesh(parent, mesh, name, x, y, z) {
  mesh.name = name;
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/**
 * Creates a backend-neutral material and lighting showcase.
 * All resources are ordinary Three.js objects/materials so the same scene
 * data can be rendered independently by WebGPU and WebGL 2.
 */
export function createMaterialLabDemo() {
  const root = new Group();
  root.name = "GGE Material Lab Demo";
  root.userData.ggeDemo = "material-lab";

  const pedestalMaterial = new MeshStandardMaterial({
    color: 0x151d2b,
    metalness: 0.82,
    roughness: 0.28
  });
  const chrome = new MeshPhysicalMaterial({
    color: new Color("#dce8f7"),
    metalness: 1,
    roughness: 0.055,
    clearcoat: 1,
    clearcoatRoughness: 0.035,
    envMapIntensity: 1.2
  });
  const gold = new MeshPhysicalMaterial({
    color: new Color("#d6a64c"),
    metalness: 0.96,
    roughness: 0.19,
    clearcoat: 0.72,
    clearcoatRoughness: 0.1
  });
  const glass = new MeshPhysicalMaterial({
    color: new Color("#b9e4f4"),
    metalness: 0,
    roughness: 0.045,
    transmission: 0.94,
    thickness: 0.9,
    ior: 1.52,
    clearcoat: 1,
    clearcoatRoughness: 0.035,
    envMapIntensity: 1.25
  });
  const emissive = new MeshStandardMaterial({
    color: 0x15283b,
    metalness: 0.68,
    roughness: 0.22,
    emissive: new Color("#1b8dff"),
    emissiveIntensity: 3.2
  });

  addPedestal(root, 0, 0, 1.12, pedestalMaterial);
  addPedestal(root, -2.05, -0.12, 0.86, pedestalMaterial);
  addPedestal(root, 2.05, -0.12, 0.86, pedestalMaterial);

  const hero = addDisplayMesh(
    root,
    new Mesh(new SphereGeometry(0.82, 96, 72), chrome),
    "Optical Chrome — Mirror Finish",
    0, 0.22, 0
  );

  const goldKnot = addDisplayMesh(
    root,
    new Mesh(new TorusKnotGeometry(0.58, 0.19, 240, 32, 2, 3), gold),
    "Gold — Precision Alloy",
    -2.05, 0.38, -0.12
  );
  goldKnot.rotation.set(0.22, 0.3, -0.18);

  const crystal = addDisplayMesh(
    root,
    new Mesh(new IcosahedronGeometry(0.76, 4), glass),
    "Optical Glass — Dielectric Transmission",
    2.05, 0.32, -0.12
  );
  crystal.rotation.set(0.18, 0.42, 0.12);

  const halo = addDisplayMesh(
    root,
    new Mesh(new TorusGeometry(1.08, 0.028, 16, 160), emissive),
    "Blue Emissive Halo",
    0, 0.22, 0
  );
  halo.rotation.x = Math.PI / 2.7;

  const sampleSpecs = [
    { x: -0.92, color: 0xb7c7dc, metalness: 0.05, roughness: 0.08, name: "Dielectric · Smooth" },
    { x: -0.31, color: 0xb7c7dc, metalness: 0.05, roughness: 0.42, name: "Dielectric · Satin" },
    { x: 0.31, color: 0xb7c7dc, metalness: 0.92, roughness: 0.16, name: "Metal · Polished" },
    { x: 0.92, color: 0xb7c7dc, metalness: 0.92, roughness: 0.58, name: "Metal · Brushed" }
  ];
  const samplePlinth = new Mesh(
    new CylinderGeometry(0.48, 0.54, 0.18, 96, 1),
    pedestalMaterial
  );
  samplePlinth.name = "PBR Sample Display Plinth";
  samplePlinth.scale.set(3.15, 1, 0.48);
  samplePlinth.position.set(0, -0.1, 1.68);
  samplePlinth.castShadow = true;
  samplePlinth.receiveShadow = true;
  root.add(samplePlinth);

  const sampleGroup = new Group();
  sampleGroup.name = "PBR Roughness and Metalness Samples";
  sampleGroup.position.set(0, -0.02, 1.68);
  root.add(sampleGroup);
  for (const spec of sampleSpecs) {
    const material = new MeshPhysicalMaterial({
      color: spec.color,
      metalness: spec.metalness,
      roughness: spec.roughness,
      clearcoat: 0.35,
      clearcoatRoughness: 0.12
    });
    addDisplayMesh(
      sampleGroup,
      new Mesh(new SphereGeometry(0.22, 48, 36), material),
      spec.name,
      spec.x, 0.23, 0
    );
  }

  const rimLight = new PointLight(new Color("#75baff"), 34, 12, 2);
  rimLight.name = "Demo Blue Rim Light";
  rimLight.position.set(-3.2, 3.8, 2.2);
  root.add(rimLight);
  const warmLight = new PointLight(new Color("#ffcf91"), 26, 10, 2);
  warmLight.name = "Demo Warm Fill Light";
  warmLight.position.set(3.4, 2.8, -2.2);
  root.add(warmLight);

  const animationStart = performance.now();
  hero.onBeforeRender = () => {
    const elapsed = (performance.now() - animationStart) * 0.00018;
    hero.rotation.y = elapsed;
    goldKnot.rotation.y = 0.3 + elapsed * 0.72;
    crystal.rotation.y = 0.42 - elapsed * 0.38;
    halo.rotation.z = elapsed * 0.55;
  };

  root.userData.ggeDispose = () => {
    const geometries = new Set();
    const materials = new Set();
    root.traverse((object) => {
      if (object.geometry) geometries.add(object.geometry);
      if (Array.isArray(object.material)) {
        for (const material of object.material) materials.add(material);
      } else if (object.material) {
        materials.add(object.material);
      }
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    root.clear();
  };

  return root;
}

export function disposeMaterialLabDemo(root) {
  if (!root?.userData?.ggeDemo || typeof root.userData.ggeDispose !== "function") return false;
  const dispose = root.userData.ggeDispose;
  delete root.userData.ggeDispose;
  delete root.userData.ggeDemo;
  root.removeFromParent();
  dispose();
  return true;
}
