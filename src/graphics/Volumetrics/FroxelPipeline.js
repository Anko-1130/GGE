import { FroxelLightingInjectionPass } from "./FroxelLightingInjectionPass.js";
import { FroxelVolumePass } from "./FroxelVolumePass.js";
import { FroxelGrid } from "./FroxelMath.js";

/**
 * Complete froxel stage: injects sun/local-light scattering into medium cells,
 * integrates front-to-back radiance/transmittance, and exposes the resulting
 * 3D GPU texture for the HDRPipeline camera composite.
 */
export class FroxelPipeline {
  constructor(device, grid) {
    if (!device) throw new TypeError("FroxelPipeline requires a GPUDevice.");
    if (!(grid instanceof FroxelGrid)) throw new TypeError("FroxelPipeline requires a FroxelGrid.");
    this.device = device;
    this.grid = grid;
    this.injectionPass = new FroxelLightingInjectionPass(device, grid);
    this.volumePass = new FroxelVolumePass(device, grid);
    this.initialized = false;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.initialized) return this;
    await Promise.all([
      this.injectionPass.initialize(),
      this.volumePass.initialize()
    ]);
    this.#assertActive();
    this.initialized = true;
    return this;
  }

  async update(options = {}) {
    this.#assertActive();
    await this.initialize();
    const sourceTerms = await this.injectionPass.dispatch(options);
    return await this.volumePass.integrate(sourceTerms);
  }

  get volumeTexture() {
    this.#assertActive();
    if (!this.initialized || !this.volumePass.volumeTexture) {
      throw new Error("Initialize and update the FroxelPipeline before using its integrated volume texture.");
    }
    return this.volumePass.volumeTexture;
  }

  #assertActive() {
    if (this.disposed) throw new Error("FroxelPipeline has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.injectionPass.dispose();
    this.volumePass.dispose();
    this.injectionPass = null;
    this.volumePass = null;
    this.device = null;
    this.initialized = false;
    this.disposed = true;
  }
}
