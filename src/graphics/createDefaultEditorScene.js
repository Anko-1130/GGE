import {
  AxesHelper,
  Color,
  DirectionalLight,
  GridHelper,
  HemisphereLight,
  PerspectiveCamera,
  Scene
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

/**
 * Lightweight, editable startup scene.
 *
 * The editor shell, grid and preview lights are intentionally separate from
 * the optional graphics showcases and atmospheric environment pipeline.
 */
export function createDefaultEditorScene({ name = "Main Scene" } = {}) {
  const scene = new Scene();
  scene.name = name;
  scene.background = new Color("#202329");
  scene.userData.ggeEditorDefault = true;
  scene.userData.ggeNightSkyEnabled = false;
  // A mesh-free edit scene has no occluders; enable contact AO when geometry is imported.
  scene.userData.ggeContactAOEnabled = false;

  const grid = new GridHelper(200, 200, 0x646b76, 0x373c44);
  grid.name = "Editor Grid";
  grid.position.y = -0.001;
  const gridMaterials = Array.isArray(grid.material) ? grid.material : [grid.material];
  for (const material of gridMaterials) {
    material.transparent = true;
    material.opacity = 0.32;
    material.depthWrite = false;
  }
  grid.userData.ggeEnvironment = true;
  scene.add(grid);

  const axes = new AxesHelper(1.75);
  axes.name = "World Axes";
  axes.renderOrder = 2;
  axes.userData.ggeEnvironment = true;
  scene.add(axes);

  const hemisphere = new HemisphereLight(0xdbe7ff, 0x20242a, 1.35);
  hemisphere.name = "Editor Ambient";
  hemisphere.userData.ggeEnvironment = true;
  scene.add(hemisphere);

  const key = new DirectionalLight(0xffffff, 2.1);
  key.name = "Editor Key Light";
  key.position.set(5, 8, 4);
  key.userData.ggeEnvironment = true;
  scene.add(key);

  const camera = new PerspectiveCamera(50, 1, 0.05, 2000);
  camera.position.set(7.2, 5.4, 9.2);
  camera.lookAt(0, 0, 0);

  const controlsFactory = element => {
    const controls = new OrbitControls(camera, element);
    controls.target.set(0, 0, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = true;
    controls.screenSpacePanning = true;
    controls.panSpeed = 0.72;
    controls.rotateSpeed = 0.62;
    controls.zoomSpeed = 0.85;
    controls.minDistance = 0.05;
    controls.maxDistance = Infinity;
    controls.update();
    return controls;
  };

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    grid.geometry.dispose();
    for (const material of gridMaterials) material.dispose();
    axes.geometry.dispose();
    axes.material.dispose();
  };

  return { scene, camera, controlsFactory, dispose };
}
