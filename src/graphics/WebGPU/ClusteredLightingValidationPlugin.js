import { ClusteredLightAssigner } from "./ClusteredLightAssigner.js";
import { packLightClusterBounds } from "../Lighting/LightClusterBounds.js";
import { GPUProbeIrradianceEvaluator } from "./GPUProbeIrradianceEvaluator.js";

export class ClusteredLightingValidationPlugin {
  constructor() {
    this.name = "gpu-clustered-lighting-validation";
    this.dependencies = ["gpu-visibility-validation"];
    this.assigner = null;
    this.irradianceEvaluator = null;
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
    this.irradianceEvaluator = new GPUProbeIrradianceEvaluator(device);
    const coefficients = new Float32Array(27);
    coefficients[0] = 1;
    coefficients[1] = 0.5;
    coefficients[2] = 0.25;
    const normals = new Float32Array([0, 1, 0, 0]);
    await this.irradianceEvaluator.evaluate(coefficients, normals);
    const irradiance = await this.irradianceEvaluator.readback(1);
    const expectedIrradiance = [Math.PI * 0.28209479177387814, Math.PI * 0.28209479177387814 * 0.5, Math.PI * 0.28209479177387814 * 0.25];
    for (let channel = 0; channel < 3; channel += 1) {
      if (Math.abs(irradiance[channel] - expectedIrradiance[channel]) > 1e-4) {
        throw new Error("GPU SH9 irradiance self-test returned an incorrect value.");
      }
    }
    engine.clusteredLightAssigner = this.assigner;
    engine.gpuProbeIrradianceEvaluator = this.irradianceEvaluator;
    engine.clusteredLightingValidation = Object.freeze({ passed: true, clusters: 8, lights: 2, sh9Evaluations: 1, overflow: false });
  }

  dispose({ engine }) {
    this.irradianceEvaluator?.dispose();
    this.irradianceEvaluator = null;
    this.assigner?.dispose();
    this.assigner = null;
    engine.clusteredLightAssigner = null;
    engine.gpuProbeIrradianceEvaluator = null;
  }
}