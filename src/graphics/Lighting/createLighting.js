import { AmbientLight, DirectionalLight, HemisphereLight } from "three/webgpu";

export function createLighting(scene) {
  const hemisphere = new HemisphereLight(0xc4d9ff, 0x171b27, 1.15);
  hemisphere.name = "GGE Hemisphere";
  scene.add(hemisphere);

  const ambient = new AmbientLight(0xffffff, 0.18);
  ambient.name = "GGE Ambient Fill";
  scene.add(ambient);

  const key = new DirectionalLight(0xffe5c2, 3.6);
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