import { ClusteredLightAssigner } from "./ClusteredLightAssigner.js";
import { packLightClusterBounds } from "../Lighting/LightClusterBounds.js";

export class ClusteredLightingValidationPlugin {
  constructor() {
    this.name = "gpu-clustered-lighting-validation";
    this.dependencies = ["gpu-visibility-validation"];
    this.assigner = null;
  }

  async initialize({ engine, device }) {
    this.assigner = new ClusteredLightAssigner(device, { maxLightsPerCluster: 2 });
    const grid = [2, 2, 2];
    const bounds = packLightClusterBounds([
      { min: [0, 0, 0], max: [1, 1, 1] },
      { min: [1, 0, 0], max: [1, 0, 0] }
    ], grid);
    await this.assigner.build(bounds, grid);
    const result = await this.assigner.readback();
    const expected = [1, 2, 1, 1, 1, 1, 1, 1];
    if (result.overflow || result.counts.some((count, index) => count !== expected[index])) {
      throw new Error("GPU clustered-light self-test returned an invalid cluster occupancy map.");
    }
    const sharedClusterStart = 1 * 2;
    const sharedLights = [...result.indices.slice(sharedClusterStart, sharedClusterStart + 2)].sort((a, b) => a - b);
    if (sharedLights[0] !== 0 || sharedLights[1] !== 1) {
      throw new Error("GPU clustered-light self-test returned invalid light indices.");
    }
    engine.clusteredLightAssigner = this.assigner;
    engine.clusteredLightingValidation = Object.freeze({ passed: true, clusters: 8, lights: 2, overflow: false });
  }

  dispose({ engine }) {
    this.assigner?.dispose();
    this.assigner = null;
    engine.clusteredLightAssigner = null;
  }
}