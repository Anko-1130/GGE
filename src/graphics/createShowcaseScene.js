import {
  AmbientLight,
  Color,
  DirectionalLight,
  HemisphereLight,
  IcosahedronGeometry,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  SphereGeometry,
  TorusKnotGeometry
} from "three/webgpu";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

function createLighting(scene) {
  const hemisphere = new HemisphereLight(0xc4d9ff, 0x171b27, 0.8);
  hemisphere.name = "GGE Hemisphere";
  scene.add(hemisphere);

  const ambient = new AmbientLight(0xffffff, 0.12);
  ambient.name = "GGE Ambient Fill";
  scene.add(ambient);

  const key = new DirectionalLight(0xffe5c2, 3.1);
  key.name = "GGE Key Light";
  key.position.set(-5, 9, 6);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 45;
  key.shadow.camera.left = -14;
  key.shadow.camera.right = 14;
  key.shadow.camera.top = 14;
  key.shadow.camera.bottom = -14;
  key.shadow.normalBias = 0.035;
  scene.add(key);
  return { hemisphere, ambient, key };
}

function disposeSceneResources(scene) {
  const geometries = new Set();
  const materials = new Set();
  scene.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    if (Array.isArray(object.material)) object.material.forEach((material) => materials.add(material));
    else if (object.material) materials.add(object.material);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

export function createShowcaseScene(renderer, skyBackgroundTexture = null) {
  if (!renderer?.hasInitialized?.()) throw new Error("Create the showcase only after the WebGPU renderer has initialized.");

  const pmremGenerator = new PMREMGenerator(renderer);
  let roomEnvironment = null;
  let environmentTarget;
  try {
    if (skyBackgroundTexture) {
      environmentTarget = pmremGenerator.fromEquirectangular(skyBackgroundTexture);
    } else {
      roomEnvironment = new RoomEnvironment();
      environmentTarget = pmremGenerator.fromScene(roomEnvironment, 0.04, 0.1, 100, { size: 256 });
    }
  } finally {
    pmremGenerator.dispose();
  }

  const scene = new Scene();
  scene.background = skyBackgroundTexture || new Color("#080b11");
  scene.environment = environmentTarget.texture;
  scene.environmentIntensity = 0.9;
  const camera = new PerspectiveCamera(48, 1, 0.05, 500);
  camera.position.set(8.4, 5.8, 10.8);
  camera.lookAt(0, 1, 0);
  createLighting(scene);

  const floor = new Mesh(
    new PlaneGeometry(200, 200),
    new MeshStandardMaterial({ color: 0x111722, roughness: 0.82, metalness: 0.12 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.9;
  floor.receiveShadow = true;
  scene.add(floor);

  const heroMaterial = new MeshPhysicalMaterial({
    color: new Color("#93aee8"),
    metalness: 0.72,
    roughness: 0.2,
    clearcoat: 0.8,
    clearcoatRoughness: 0.12,
    envMapIntensity: 1.15
  });
  const animatedObject = new Mesh(new TorusKnotGeometry(1.12, 0.34, 320, 40, 2, 3), heroMaterial);
  animatedObject.name = "Aether Hero Knot";
  animatedObject.position.set(0, 1.15, 0);
  animatedObject.castShadow = true;
  animatedObject.receiveShadow = true;
  scene.add(animatedObject);

  const left = new Mesh(
    new SphereGeometry(0.82, 72, 56),
    new MeshStandardMaterial({ color: 0xc18b68, metalness: 0.25, roughness: 0.34 })
  );
  left.position.set(-3, 0, -0.5);
  left.castShadow = true;
  left.receiveShadow = true;
  scene.add(left);

  const right = new Mesh(
    new IcosahedronGeometry(0.92, 5),
    new MeshPhysicalMaterial({
      color: 0x789b9c, metalness: 0.42, roughness: 0.28,
      transmission: 0.08, thickness: 0.7, envMapIntensity: 1.25
    })
  );
  right.position.set(3.1, 0.12, -0.35);
  right.castShadow = true;
  right.receiveShadow = true;
  scene.add(right);

  const controlsFactory = (element) => {
    const controls = new OrbitControls(camera, element);
    controls.target.set(0, 0.7, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 3.2;
    controls.maxDistance = 32;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.update();
    return controls;
  };

  return {
    scene, camera, animatedObject, controlsFactory,
    dispose() {
      scene.environment = null;
      environmentTarget.dispose();
      disposeSceneResources(scene);
      if (roomEnvironment) {
        disposeSceneResources(roomEnvironment);
        roomEnvironment.clear();
      }
      scene.clear();
    }
  };
}