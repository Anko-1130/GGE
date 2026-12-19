import froxelShader from "../../shaders/froxel-integrate.wgsl?raw";
import { FroxelGrid } from "./FroxelMath.js";

function requiredBufferSize(buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes) {
    throw new RangeError(label + " GPUBuffer is missing or too small.");
  }
}

export class FroxelVolumePass {
  constructor(device, grid) {
    if (!device) throw new TypeError("FroxelVolumePass requires a GPUDevice.");
    if (!(grid instanceof FroxelGrid)) throw new TypeError("FroxelVolumePass requires a FroxelGrid.");
    if (grid.columns > device.limits.maxTextureDimension3D ||
        grid.rows > device.limits.maxTextureDimension3D ||
        grid.depthSlices > device.limits.maxTextureDimension3D) {
      throw new RangeError("Froxel volume dimensions exceed maxTextureDimension3D.");
    }
    this.device = device;
    this.grid = grid;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.parameterBuffer = null;
    this.volumeTexture = null;
    this.bindGroup = null;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline && this.volumeTexture) return this;
    if (this.pipelinePromise) return this.pipelinePromise;

    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({
        label: "GGE Froxel Volume Integration",
        code: froxelShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Froxel Integration Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      const parameterBuffer = this.device.createBuffer({
        label: "GGE Froxel Integration Parameters",
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      let volumeTexture;
      try {
        volumeTexture = this.device.createTexture({
          label: "GGE Integrated Froxel Radiance and Transmittance",
          size: {
            width: this.grid.columns,
            height: this.grid.rows,
            depthOrArrayLayers: this.grid.depthSlices
          },
          dimension: "3d",
          format: "rgba16float",
          usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
        });
      } catch (error) {
        parameterBuffer.destroy();
        throw error;
      }
      this.pipeline = pipeline;
      this.parameterBuffer = parameterBuffer;
      this.volumeTexture = volumeTexture;
      return this;
    })();

    try {
      return await this.pipelinePromise;
    } catch (error) {
      this.pipelinePromise = null;
      this.pipeline = null;
      this.parameterBuffer?.destroy();
      this.volumeTexture?.destroy();
      this.parameterBuffer = null;
      this.volumeTexture = null;
      throw error;
    }
  }

  async integrate(sourceTermsBuffer) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();

    const requiredBytes = this.grid.count * 16;
    if (!Number.isSafeInteger(requiredBytes) ||
        requiredBytes > this.device.limits.maxStorageBufferBindingSize ||
        requiredBytes > this.device.limits.maxBufferSize) {
      throw new RangeError("Froxel source-term buffer exceeds the active GPU storage limit.");
    }
    requiredBufferSize(sourceTermsBuffer, requiredBytes, "Froxel source-term");

    const parameters = new ArrayBuffer(32);
    const uints = new Uint32Array(parameters);
    const floats = new Float32Array(parameters);
    uints.set([
      this.grid.columns,
      this.grid.rows,
      this.grid.depthSlices,
      this.grid.tileSize
    ]);
    floats[4] = this.grid.near;
    floats[5] = this.grid.far;
    this.device.queue.writeBuffer(this.parameterBuffer, 0, parameters);

    const bindGroup = this.device.createBindGroup({
      label: "GGE Froxel Integration Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: sourceTermsBuffer } },
        { binding: 1, resource: this.volumeTexture.createView({ dimension: "3d" }) },
        { binding: 2, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Froxel Integration" });
    const pass = encoder.beginComputePass({ label: "Front-to-Back Froxel Integration" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(
      Math.ceil(this.grid.columns / 8),
      Math.ceil(this.grid.rows / 8),
      1
    );
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.volumeTexture;
  }

  #assertActive() {
    if (this.disposed) throw new Error("FroxelVolumePass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.volumeTexture?.destroy();
    this.parameterBuffer?.destroy();
    this.volumeTexture = null;
    this.parameterBuffer = null;
    this.pipeline = null;
    this.bindGroup = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}
