import compactShader from "../../shaders/visibility-compact.wgsl?raw";

const WORKGROUP_SIZE = 64;

export class GPUVisibilityCompactor {
  constructor(device) {
    if (!device) throw new TypeError("GPUVisibilityCompactor requires a GPUDevice.");
    this.device = device;
    this.pipeline = null;
    this.counterBuffer = null;
    this.indexBuffer = null;
    this.indirectBuffer = null;
    this.configBuffer = null;
    this.compactBindGroup = null;
    this.finalizeBindGroup = null;
    this.capacity = 0;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    const module = this.device.createShaderModule({ label: "GGE Visible Instance Compaction", code: compactShader });
    this.pipeline = await this.device.createComputePipelineAsync({
      label: "GGE Visibility Compaction Pipeline",
      layout: "auto",
      compute: { module, entryPoint: "compact" }
    });
    this.finalizePipeline = await this.device.createComputePipelineAsync({
      label: "GGE Indirect Draw Argument Finalization",
      layout: "auto",
      compute: { module, entryPoint: "finalizeIndirectArguments" }
    });
    return this;
  }

  async compact(visibilityBuffer, itemCount, {
    vertexCount = 0,
    firstVertex = 0,
    firstInstance = 0
  } = {}) {
    this.#assertActive();
    await this.initialize();
    if (!visibilityBuffer || typeof visibilityBuffer !== "object") throw new TypeError("Compaction requires a GPU visibility buffer.");
    if (!Number.isInteger(itemCount) || itemCount < 0) throw new RangeError("Visibility item count must be a non-negative integer.");
    for (const [name, value] of Object.entries({ vertexCount, firstVertex, firstInstance })) {
      if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new RangeError(`${name} must be a uint32 value.`);
    }
    if (itemCount === 0) throw new RangeError("Visibility compaction needs at least one input item.");
    if (Math.ceil(itemCount / WORKGROUP_SIZE) > this.device.limits.maxComputeWorkgroupsPerDimension) {
      throw new RangeError("Visibility compaction exceeds maxComputeWorkgroupsPerDimension.");
    }

    this.#ensureCapacity(itemCount, visibilityBuffer);
    const config = new Uint32Array([itemCount, vertexCount, firstVertex, firstInstance]);
    this.device.queue.writeBuffer(this.configBuffer, 0, config);

    const encoder = this.device.createCommandEncoder({ label: "GGE GPU Visibility Compaction" });
    encoder.clearBuffer(this.counterBuffer);
    const compactPass = encoder.beginComputePass({ label: "Compact Visible Instance IDs" });
    compactPass.setPipeline(this.pipeline);
    compactPass.setBindGroup(0, this.compactBindGroup);
    compactPass.dispatchWorkgroups(Math.ceil(itemCount / WORKGROUP_SIZE));
    compactPass.end();

    const finalizePass = encoder.beginComputePass({ label: "Build Indirect Draw Arguments" });
    finalizePass.setPipeline(this.finalizePipeline);
    finalizePass.setBindGroup(0, this.finalizeBindGroup);
    finalizePass.dispatchWorkgroups(1);
    finalizePass.end();

    this.device.queue.submit([encoder.finish()]);
    return Object.freeze({
      itemCount,
      visibleIndicesBuffer: this.indexBuffer,
      indirectArgumentsBuffer: this.indirectBuffer
    });
  }

  #ensureCapacity(itemCount, visibilityBuffer) {
    if (itemCount > this.capacity || !this.counterBuffer) {
      this.#destroyBuffers();
      const capacity = 2 ** Math.ceil(Math.log2(Math.max(1, itemCount)));
      const byteLength = capacity * 4;
      const limit = Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize);
      if (byteLength > limit) throw new RangeError("Visibility compaction buffer exceeds GPU storage limits.");
      this.capacity = capacity;

      this.counterBuffer = this.device.createBuffer({
        label: "GGE Visible Instance Counter",
        size: 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
      });
      this.indexBuffer = this.device.createBuffer({
        label: "GGE Compacted Visible Instance IDs",
        size: byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
      });
      this.indirectBuffer = this.device.createBuffer({
        label: "GGE Indirect Draw Arguments",
        size: 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC
      });
      this.configBuffer = this.device.createBuffer({
        label: "GGE Compaction Configuration",
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
    }

    // The source flags can change every frame or be replaced after culler growth.
    this.compactBindGroup = this.device.createBindGroup({
      label: "GGE Visibility Compaction Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: visibilityBuffer } },
        { binding: 1, resource: { buffer: this.indexBuffer } },
        { binding: 2, resource: { buffer: this.counterBuffer } },
        { binding: 4, resource: { buffer: this.configBuffer } }
      ]
    });
    this.finalizeBindGroup = this.device.createBindGroup({
      label: "GGE Indirect Draw Finalization Bind Group",
      layout: this.finalizePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 2, resource: { buffer: this.counterBuffer } },
        { binding: 3, resource: { buffer: this.indirectBuffer } },
        { binding: 4, resource: { buffer: this.configBuffer } }
      ]
    });
  }

  async readback(visibleCapacity = this.capacity) {
    this.#assertActive();
    if (!this.counterBuffer || !Number.isInteger(visibleCapacity) || visibleCapacity < 0 || visibleCapacity > this.capacity) {
      throw new RangeError("Invalid visibility compaction readback capacity.");
    }
    const indexBytes = Math.max(4, visibleCapacity * 4);
    const counters = this.#createReadback(4, "GGE Visibility Counter Readback");
    const indices = this.#createReadback(indexBytes, "GGE Visibility IDs Readback");
    const argumentsBuffer = this.#createReadback(16, "GGE Indirect Arguments Readback");
    const encoder = this.device.createCommandEncoder({ label: "GGE Visibility Readback" });
    encoder.copyBufferToBuffer(this.counterBuffer, 0, counters, 0, 4);
    encoder.copyBufferToBuffer(this.indexBuffer, 0, indices, 0, indexBytes);
    encoder.copyBufferToBuffer(this.indirectBuffer, 0, argumentsBuffer, 0, 16);
    this.device.queue.submit([encoder.finish()]);
    try {
      await Promise.all([
        counters.mapAsync(GPUMapMode.READ),
        indices.mapAsync(GPUMapMode.READ),
        argumentsBuffer.mapAsync(GPUMapMode.READ)
      ]);
      const visibleCount = new Uint32Array(counters.getMappedRange().slice(0))[0];
      return {
        visibleCount,
        visibleIndices: new Uint32Array(indices.getMappedRange().slice(0)).slice(0, visibleCount),
        indirectArguments: new Uint32Array(argumentsBuffer.getMappedRange().slice(0))
      };
    } finally {
      for (const buffer of [counters, indices, argumentsBuffer]) {
        if (buffer.mapState === "mapped") buffer.unmap();
        buffer.destroy();
      }
    }
  }

  #createReadback(size, label) {
    return this.device.createBuffer({ label, size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  }

  #assertActive() {
    if (this.disposed) throw new Error("GPUVisibilityCompactor has been disposed.");
  }

  #destroyBuffers() {
    for (const buffer of [this.counterBuffer, this.indexBuffer, this.indirectBuffer, this.configBuffer]) {
      buffer?.destroy();
    }
    this.counterBuffer = null;
    this.indexBuffer = null;
    this.indirectBuffer = null;
    this.configBuffer = null;
    this.compactBindGroup = null;
    this.finalizeBindGroup = null;
    this.capacity = 0;
  }

  dispose() {
    if (this.disposed) return;
    this.#destroyBuffers();
    this.pipeline = null;
    this.finalizePipeline = null;
    this.disposed = true;
  }
}