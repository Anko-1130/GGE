import { Color, MeshPhysicalNodeMaterial, MeshSSSNodeMaterial } from "three/webgpu";
import { color, float } from "three/tsl";
import { createPhysicalMaterialConfig } from "./PhysicalMaterialConfig.js";

export function createLayeredPhysicalMaterial(options = {}) {
  const config = createPhysicalMaterialConfig(options);
  const MaterialType = config.sss ? MeshSSSNodeMaterial : MeshPhysicalNodeMaterial;
  const material = new MaterialType({
    color: new Color(...config.color),
    metalness: config.metalness,
    roughness: config.roughness,
    ior: config.ior,
    specularIntensity: config.specularIntensity,
    clearcoat: config.clearcoat,
    clearcoatRoughness: config.clearcoatRoughness,
    sheen: config.sheen,
    sheenColor: new Color(...config.sheenColor),
    sheenRoughness: config.sheenRoughness,
    anisotropy: config.anisotropy,
    anisotropyRotation: config.anisotropyRotation,
    iridescence: config.iridescence,
    iridescenceIOR: config.iridescenceIOR,
    iridescenceThicknessMinimum: config.iridescenceThicknessMinimum,
    iridescenceThicknessMaximum: config.iridescenceThicknessMaximum,
    transmission: config.transmission,
    thickness: config.thickness,
    attenuationColor: new Color(...config.attenuationColor),
    attenuationDistance: config.attenuationDistance,
    dispersion: config.dispersion
  });

  if (config.sss) {
    material.thicknessColorNode = color(new Color(...config.sss.color));
    material.thicknessDistortionNode = float(config.sss.distortion);
    material.thicknessAmbientNode = float(config.sss.ambient);
    material.thicknessAttenuationNode = float(config.sss.attenuation);
    material.thicknessPowerNode = float(config.sss.power);
    material.thicknessScaleNode = float(config.sss.scale);
    material.userData.ggeSSSMode = "three-r187-experimental-direct-translucency-approximation";
  }

  material.userData.ggePhysicalMaterial = Object.freeze({
    model: "three-r187-energy-aware-physical-node-material",
    layeredLobes: Object.freeze({
      base: true,
      clearcoat: config.clearcoat > 0,
      sheen: config.sheen > 0,
      anisotropy: config.anisotropy > 0,
      iridescence: config.iridescence > 0,
      transmission: config.transmission > 0,
      subsurfaceApproximation: Boolean(config.sss)
    })
  });
  return material;
}
