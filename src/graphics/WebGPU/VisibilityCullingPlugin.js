import { GPUVisibilityCuller } from "./GPUVisibilityCuller.js";
import { GPUVisibilityCompactor } from "./GPUVisibilityCompactor.js";

export class VisibilityCullingPlugin {
  constructor() {
    this.name = "gpu-visibility-validation";
    this.dependencies = [];
    this.culler = null;
    this.compactor = null;
    this.validationResult = null;
  }

  async initialize({ engine, device }) {
    this.culler = new GPUVisibilityCuller(device);
    const spheres = new Float32Array([
      0, 0, 0, 0.1,
      3, 0, 0, 0.1
    ]);
    const cubePlanes = new Float32Array([
      1, 0, 0, 1,
      -1, 0, 0, 1,
      0, 1, 0, 1,
      0, -1, 0, 1,
      0, 0, 1, 1,
      0, 0, -1, 1
    ]);
    const { count } = await this.culler.cull(spheres, cubePlanes);
    const visibility = await this.culler.readVisibility(count);
    if (visibility[0] !== 1 || visibility[1] !== 0) {
      this.culler.dispose();
      this.culler = null;
      throw new Error("GPU visibility compute self-test returned an incorrect result.");
    }
    this.compactor = new GPUVisibilityCompactor(device);
    await this.compactor.compact(this.culler.visibilityBuffer, count, {
      vertexCount: 36,
      firstVertex: 0,
      firstInstance: 0
    });
    const compacted = await this.compactor.readback(count);
    const visibleIds = [...compacted.visibleIndices].sort((a, b) => a - b);
    if (compacted.visibleCount !== 1 || visibleIds[0] !== 0 ||
        compacted.indirectArguments[0] !== 36 || compacted.indirectArguments[1] !== 1) {
      throw new Error("GPU indirect draw compaction self-test returned invalid arguments.");
    }
    this.validationResult = Object.freeze({
      passed: true,
      testedSpheres: count,
      visibleSpheres: visibility[0],
      rejectedSpheres: count - visibility[0],
      compactedInstances: compacted.visibleCount,
      indirectVertexCount: compacted.indirectArguments[0]
    });
    engine.gpuVisibilityCuller = this.culler;
    engine.gpuComputeValidation = this.validationResult;
  }

  dispose({ engine }) {
    this.compactor?.dispose();
    this.compactor = null;
    this.culler?.dispose();
    this.culler = null;
    engine.gpuVisibilityCuller = null;
  }
}