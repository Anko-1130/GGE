import depthInitShader from "../../shaders/depth-pyramid-init.wgsl?raw";
import depthReduceShader from "../../shaders/depth-pyramid-reduce.wgsl?raw";

const WORKGROUP_SIZE = 8;

export function getDepthPyramidMipCount(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError("Depth pyramid dimensions must be positive integers.");
  }
  return Math.floor(Math.log2(Math.max(width, height))) + 1;
}

export class DepthPyramidGenerator {
  constructor(device) {
    if (!device) throw new TypeError("DepthPyramidGenerator requires a GPUDevice.");
    this.device = device;
    this.initializePromise = null;
    this.initPipeline = null;
    this.reducePipeline = null;
    this.texture = null;
    this.width = 0;
    this.height = 0;
    this.mipLevelCount = 0;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.initializePromise) return this.initializePromise;
    this.initializePromise = (async () => {
      const initModule = this.device.createShaderModule({ label: "GGE HZB Depth Copy", code: depthInitShader });
      const reduceModule = this.device.createShaderModule({ label: "GGE HZB Max Reduction", code: depthReduceShader });
      [this.initPipeline, this.reducePipeline] = await Promise.all([
        this.device.createComputePipelineAsync({
          label: "GGE HZB Depth Copy Pipeline",
          layout: "auto",
          compute: { module: initModule, entryPoint: "main" }
        }),
        this.device.createComputePipelineAsync({
          label: "GGE HZB Max Reduction Pipeline",
          layout: "auto",
          compute: { module: reduceModule, entryPoint: "main" }
        })
      ]);
      return this;
    })();
    try {
      return await this.initializePromise;
    } catch (error) {
      this.initializePromise = null;
      throw error;
    }
  }

  async generate(depthTexture, width, height) {
    this.#assertActive();
    if (!depthTexture?.createView) throw new TypeError("HZB input must be a GPU depth texture.");
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new RangeError("HZB dimensions must be positive integers.");
    }
    if (width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("HZB dimensions exceed maxTextureDimension2D.");
    }
    await this.initialize();

    if (this.width !== width || this.height !== height) {
      this.texture?.destroy();
      this.width = width;
      this.height = height;
      this.mipLevelCount = getDepthPyramidMipCount(width, height);
      this.texture = this.device.createTexture({
        label: "GGE Hierarchical Z Depth Pyramid",
        size: { width, height, depthOrArrayLayers: 1 },
        mipLevelCount: this.mipLevelCount,
        format: "r32float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC
      });
    }

    const encoder = this.device.createCommandEncoder({ label: "GGE HZB Generation" });
    const firstView = this.texture.createView({ dimension: "2d", baseMipLevel: 0, mipLevelCount: 1 });
    const firstBindGroup = this.device.createBindGroup({
      label: "GGE HZB Source Depth",
      layout: this.initPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: depthTexture.createView({ dimension: "2d", baseMipLevel: 0, mipLevelCount: 1 }) },
        { binding: 1, resource: firstView }
      ]
    });
    const firstPass = encoder.beginComputePass({ label: "HZB Level 0" });
    firstPass.setPipeline(this.initPipeline);
    firstPass.setBindGroup(0, firstBindGroup);
    firstPass.dispatchWorkgroups(Math.ceil(width / WORKGROUP_SIZE), Math.ceil(height / WORKGROUP_SIZE));
    firstPass.end();

    for (let level = 1; level < this.mipLevelCount; level += 1) {
      const sourceView = this.texture.createView({ dimension: "2d", baseMipLevel: level - 1, mipLevelCount: 1 });
      const destinationView = this.texture.createView({ dimension: "2d", baseMipLevel: level, mipLevelCount: 1 });
      const bindGroup = this.device.createBindGroup({
        label: `GGE HZB Reduction ${level}`,
        layout: this.reducePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: sourceView },
          { binding: 1, resource: destinationView }
        ]
      });
      const mipWidth = Math.max(1, width >> level);
      const mipHeight = Math.max(1, height >> level);
      const pass = encoder.beginComputePass({ label: `HZB Level ${level}` });
      pass.setPipeline(this.reducePipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(
        Math.ceil(mipWidth / WORKGROUP_SIZE),
        Math.ceil(mipHeight / WORKGROUP_SIZE)
      );
      pass.end();
    }

    this.device.queue.submit([encoder.finish()]);
    return this.texture;
  }

  #assertActive() {
    if (this.disposed) throw new Error("DepthPyramidGenerator has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.texture?.destroy();
    this.texture = null;
    this.initPipeline = null;
    this.reducePipeline = null;
    this.initializePromise = null;
    this.disposed = true;
  }
}