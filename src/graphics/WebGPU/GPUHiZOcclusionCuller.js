import occlusionShader from "../../shaders/hiz-occlusion-cull.wgsl?raw";
import { packOcclusionCandidates } from "./HiZOcclusionMath.js";

const WORKGROUP_SIZE = 64;

export class GPUHiZOcclusionCuller {
  constructor(device) {
    if (!device) throw new TypeError("GPUHiZOcclusionCuller requires a GPUDevice.");
    this.device = device;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.candidateBuffer = null;
    this.visibilityBuffer = null;
    this.configurationBuffer = null;
    this.bindGroup = null;
    this.capacity = 0;
    this.activeCount = 0;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({ label: "GGE Hi-Z Occlusion Culling", code: occlusionShader });
      this.pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Hi-Z Occlusion Culling Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      return this;
    })();
    try {
      return await this.pipelinePromise;
    } catch (error) {
      this.pipelinePromise = null;
      throw error;
    }
  }

  async cull(depthPyramid, candidates, { width = depthPyramid?.width, height = depthPyramid?.height } = {}) {
    this.#assertActive();
    await this.initialize();
    if (!depthPyramid?.createView || !Number.isInteger(depthPyramid.mipLevelCount) || depthPyramid.mipLevelCount < 1) {
      throw new TypeError("Hi-Z culling requires a GPU depth pyramid with mip levels.");
    }
    if (depthPyramid.format !== "r32float") throw new TypeError("Hi-Z culling depth pyramid must use r32float.");
    if (width !== depthPyramid.width || height !== depthPyramid.height) throw new RangeError("Hi-Z dimensions do not match the depth texture.");
    if (width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("Hi-Z dimensions exceed maxTextureDimension2D.");
    }
    const packed = packOcclusionCandidates(candidates, { width, height });
    const count = candidates.length;
    if (count === 0) {
      this.activeCount = 0;
      return Object.freeze({ count: 0, visibilityBuffer: null });
    }
    if (Math.ceil(count / WORKGROUP_SIZE) > this.device.limits.maxComputeWorkgroupsPerDimension) {
      throw new RangeError("Hi-Z candidate count exceeds the maximum compute dispatch dimension.");
    }

    this.#ensureCapacity(count);
    this.device.queue.writeBuffer(this.candidateBuffer, 0, packed);
    this.device.queue.writeBuffer(this.configurationBuffer, 0, new Uint32Array([
      width, height, depthPyramid.mipLevelCount, count
    ]));

    const bindGroup = this.device.createBindGroup({
      label: "GGE Hi-Z Occlusion Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: depthPyramid.createView({ dimension: "2d" }) },
        { binding: 1, resource: { buffer: this.candidateBuffer } },
        { binding: 2, resource: { buffer: this.visibilityBuffer } },
        { binding: 3, resource: { buffer: this.configurationBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Hi-Z Occlusion Dispatch" });
    const pass = encoder.beginComputePass({ label: "Hierarchical Z Visibility" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(count / WORKGROUP_SIZE));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    this.activeCount = count;
    return Object.freeze({ count, visibilityBuffer: this.visibilityBuffer });
  }

  #ensureCapacity(count) {
    if (count <= this.capacity && this.candidateBuffer) return;
    this.#destroyBuffers();
    const capacity = 2 ** Math.ceil(Math.log2(count));
    const candidateBytes = capacity * 32;
    const visibilityBytes = capacity * 4;
    const limit = Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize);
    if (candidateBytes > limit || visibilityBytes > limit) throw new RangeError("Hi-Z buffers exceed GPU storage limits.");
    this.capacity = capacity;
    this.candidateBuffer = this.device.createBuffer({
      label: "GGE Hi-Z Candidate Bounds",
      size: candidateBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    this.visibilityBuffer = this.device.createBuffer({
      label: "GGE Hi-Z Visibility Flags",
      size: visibilityBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });
    this.configurationBuffer = this.device.createBuffer({
      label: "GGE Hi-Z Configuration",
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
  }

  async readback(count = this.activeCount) {
    this.#assertActive();
    if (!this.visibilityBuffer || !Number.isInteger(count) || count < 0 || count > this.activeCount) {
      throw new RangeError("Hi-Z readback count exceeds the active result.");
    }
    if (count === 0) return new Uint32Array();
    const size = count * 4;
    const staging = this.device.createBuffer({
      label: "GGE Hi-Z Visibility Readback",
      size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.visibilityBuffer, 0, staging, 0, size);
    this.device.queue.submit([encoder.finish()]);
    try {
      await staging.mapAsync(GPUMapMode.READ);
      return new Uint32Array(staging.getMappedRange().slice(0));
    } finally {
      if (staging.mapState === "mapped") staging.unmap();
      staging.destroy();
    }
  }

  #destroyBuffers() {
    for (const buffer of [this.candidateBuffer, this.visibilityBuffer, this.configurationBuffer]) buffer?.destroy();
    this.candidateBuffer = null;
    this.visibilityBuffer = null;
    this.configurationBuffer = null;
    this.bindGroup = null;
    this.capacity = 0;
    this.activeCount = 0;
  }

  #assertActive() {
    if (this.disposed) throw new Error("GPUHiZOcclusionCuller has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.#destroyBuffers();
    this.pipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}