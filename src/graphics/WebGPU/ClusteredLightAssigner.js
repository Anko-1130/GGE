import lightBinningShader from "../../shaders/clustered-light-binning.wgsl?raw";
import { packLightClusterBounds } from "../Lighting/LightClusterBounds.js";

const WORKGROUP_SIZE = 64;

function nextPowerOfTwo(value) {
  return value <= 1 ? 1 : 2 ** Math.ceil(Math.log2(value));
}

export class ClusteredLightAssigner {
  constructor(device, { maxLightsPerCluster = 64 } = {}) {
    if (!device) throw new TypeError("ClusteredLightAssigner requires a GPUDevice.");
    if (!Number.isInteger(maxLightsPerCluster) || maxLightsPerCluster < 1) {
      throw new RangeError("maxLightsPerCluster must be a positive integer.");
    }
    this.device = device;
    this.maxLightsPerCluster = maxLightsPerCluster;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.boundsBuffer = null;
    this.countBuffer = null;
    this.indicesBuffer = null;
    this.overflowBuffer = null;
    this.configBuffer = null;
    this.bindGroup = null;
    this.lightCapacity = 0;
    this.clusterCount = 0;
    this.clusterDimensions = null;
    this.activeLightCount = 0;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({
        label: "GGE Clustered Light Binning",
        code: lightBinningShader
      });
      this.pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Clustered Light Binning Pipeline",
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

  async build(bounds, dimensions) {
    this.#assertActive();
    await this.initialize();
    if (!(bounds instanceof Uint32Array) || bounds.length % 8 !== 0) {
      throw new TypeError("Packed light bounds must be a Uint32Array of eight values per light.");
    }
    if (!Array.isArray(dimensions) || dimensions.length !== 3 ||
        dimensions.some((value) => !Number.isSafeInteger(value) || value < 1)) {
      throw new TypeError("Cluster dimensions must be three positive safe integers.");
    }
    const lightCount = bounds.length / 8;
    const clusterCount = dimensions[0] * dimensions[1] * dimensions[2];
    if (!Number.isSafeInteger(clusterCount) || clusterCount < 1) {
      throw new RangeError("Cluster grid size exceeds the safe integer range.");
    }
    if (lightCount > this.device.limits.maxComputeWorkgroupsPerDimension * WORKGROUP_SIZE) {
      throw new RangeError("Light count exceeds the maximum compute dispatch dimension.");
    }
    const limits = this.device.limits;
    const countBytes = clusterCount * 4;
    const indexCount = clusterCount * this.maxLightsPerCluster;
    const indexBytes = indexCount * 4;
    const requiredLightCapacity = nextPowerOfTwo(Math.max(1, lightCount));
    const lightBytes = requiredLightCapacity * 32;
    for (const [label, bytes] of [
      ["cluster counters", countBytes],
      ["cluster light indices", indexBytes],
      ["light bounds", lightBytes]
    ]) {
      if (!Number.isSafeInteger(bytes) || bytes > limits.maxStorageBufferBindingSize || bytes > limits.maxBufferSize) {
        throw new RangeError(`GGE ${label} exceed the active GPU storage-buffer limit.`);
      }
    }

    if (lightCount > 0 && bounds.length > 0) {
      for (let index = 0; index < lightCount; index += 1) {
        const offset = index * 8;
        for (let axis = 0; axis < 3; axis += 1) {
          const minimum = bounds[offset + axis];
          const maximum = bounds[offset + 4 + axis];
          if (minimum > maximum || maximum >= dimensions[axis]) {
            throw new RangeError(`Light ${index} bounds exceed cluster dimensions.`);
          }
        }
      }
    }

    this.#ensureBuffers(lightCount, clusterCount, dimensions, lightBytes, countBytes, indexBytes);
    this.activeLightCount = lightCount;
    if (lightCount === 0) {
      const encoder = this.device.createCommandEncoder({ label: "GGE Clear Empty Light Grid" });
      encoder.clearBuffer(this.countBuffer);
      encoder.clearBuffer(this.overflowBuffer);
      this.device.queue.submit([encoder.finish()]);
      return this.#result();
    }

    this.device.queue.writeBuffer(this.boundsBuffer, 0, bounds);
    const config = new Uint32Array(8);
    config.set([dimensions[0], dimensions[1], dimensions[2], lightCount, this.maxLightsPerCluster, 0, 0, 0]);
    this.device.queue.writeBuffer(this.configBuffer, 0, config);

    const encoder = this.device.createCommandEncoder({ label: "GGE Clustered Light Assignment" });
    encoder.clearBuffer(this.countBuffer);
    encoder.clearBuffer(this.overflowBuffer);
    const pass = encoder.beginComputePass({ label: "GPU Light Cluster Binning" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(Math.ceil(lightCount / WORKGROUP_SIZE));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.#result();
  }

  #ensureBuffers(lightCount, clusterCount, dimensions, lightBytes, countBytes, indexBytes) {
    const requiredLightCapacity = nextPowerOfTwo(Math.max(1, lightCount));
    const dimensionsChanged = this.clusterCount !== clusterCount ||
      !this.clusterDimensions ||
      this.clusterDimensions.some((value, index) => value !== dimensions[index]);
    if (requiredLightCapacity <= this.lightCapacity && !dimensionsChanged && this.bindGroup) return;

    this.#destroyBuffers();
    this.lightCapacity = requiredLightCapacity;
    this.clusterCount = clusterCount;
    this.clusterDimensions = [...dimensions];

    this.boundsBuffer = this.device.createBuffer({
      label: "GGE Light Cluster Bounds",
      size: this.lightCapacity * 32,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    this.countBuffer = this.device.createBuffer({
      label: "GGE Per Cluster Light Counts",
      size: countBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    });
    this.indicesBuffer = this.device.createBuffer({
      label: "GGE Per Cluster Light Indices",
      size: indexBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });
    this.overflowBuffer = this.device.createBuffer({
      label: "GGE Cluster Overflow Flag",
      size: 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    });
    this.configBuffer = this.device.createBuffer({
      label: "GGE Cluster Light Configuration",
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.bindGroup = this.device.createBindGroup({
      label: "GGE Clustered Light Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.boundsBuffer } },
        { binding: 1, resource: { buffer: this.countBuffer } },
        { binding: 2, resource: { buffer: this.indicesBuffer } },
        { binding: 3, resource: { buffer: this.overflowBuffer } },
        { binding: 4, resource: { buffer: this.configBuffer } }
      ]
    });
  }

  #result() {
    return Object.freeze({
      dimensions: Object.freeze([...this.clusterDimensions]),
      clusterCount: this.clusterCount,
      lightCount: this.activeLightCount,
      maxLightsPerCluster: this.maxLightsPerCluster,
      countsBuffer: this.countBuffer,
      indicesBuffer: this.indicesBuffer,
      overflowBuffer: this.overflowBuffer
    });
  }

  async readback() {
    this.#assertActive();
    if (!this.countBuffer || !this.indicesBuffer || !this.overflowBuffer) {
      throw new Error("Build the clustered light grid before readback.");
    }
    const countBytes = this.clusterCount * 4;
    const indexBytes = this.clusterCount * this.maxLightsPerCluster * 4;
    const countsStaging = this.#createReadbackBuffer(countBytes, "GGE Cluster Count Readback");
    const indicesStaging = this.#createReadbackBuffer(indexBytes, "GGE Cluster Index Readback");
    const overflowStaging = this.#createReadbackBuffer(4, "GGE Cluster Overflow Readback");
    const encoder = this.device.createCommandEncoder({ label: "GGE Clustered Light Readback" });
    encoder.copyBufferToBuffer(this.countBuffer, 0, countsStaging, 0, countBytes);
    encoder.copyBufferToBuffer(this.indicesBuffer, 0, indicesStaging, 0, indexBytes);
    encoder.copyBufferToBuffer(this.overflowBuffer, 0, overflowStaging, 0, 4);
    this.device.queue.submit([encoder.finish()]);

    try {
      const mapped = await Promise.all([
        countsStaging.mapAsync(GPUMapMode.READ),
        indicesStaging.mapAsync(GPUMapMode.READ),
        overflowStaging.mapAsync(GPUMapMode.READ)
      ]);
      const counts = new Uint32Array(countsStaging.getMappedRange().slice(0));
      const indices = new Uint32Array(indicesStaging.getMappedRange().slice(0));
      const overflow = new Uint32Array(overflowStaging.getMappedRange().slice(0))[0] !== 0;
      return { counts, indices, overflow };
    } finally {
      for (const staging of [countsStaging, indicesStaging, overflowStaging]) {
        if (staging.mapState === "mapped") staging.unmap();
        staging.destroy();
      }
    }
  }

  #createReadbackBuffer(size, label) {
    return this.device.createBuffer({
      label,
      size: Math.max(4, size),
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
  }

  #destroyBuffers() {
    for (const buffer of [this.boundsBuffer, this.countBuffer, this.indicesBuffer, this.overflowBuffer, this.configBuffer]) {
      buffer?.destroy();
    }
    this.boundsBuffer = null;
    this.countBuffer = null;
    this.indicesBuffer = null;
    this.overflowBuffer = null;
    this.configBuffer = null;
    this.bindGroup = null;
    this.lightCapacity = 0;
    this.clusterCount = 0;
    this.clusterDimensions = null;
    this.activeLightCount = 0;
  }

  #assertActive() {
    if (this.disposed) throw new Error("ClusteredLightAssigner has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.#destroyBuffers();
    this.pipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}

export { packLightClusterBounds };