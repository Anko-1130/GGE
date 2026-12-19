import selectShader from "../../shaders/restir-path-reservoir-select.wgsl?raw";

export const RESTIR_PATH_CANDIDATE_STRIDE_BYTES = 64;
export const RESTIR_PATH_RESERVOIR_STRIDE_BYTES = 80;

function requireBuffer(device, buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes ||
      bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
    throw new RangeError("ReSTIR path reservoir " + label + " GPUBuffer is missing or too small.");
  }
}

export class RestirPathReservoirSelectPass {
  constructor(device, { maxSampleCount = 32 } = {}) {
    if (!device) throw new TypeError("RestirPathReservoirSelectPass requires a GPUDevice.");
    if (!Number.isSafeInteger(maxSampleCount) || maxSampleCount < 1 || maxSampleCount > 0xffffffff) {
      throw new RangeError("ReSTIR path maxSampleCount must be a positive uint32.");
    }
    this.device = device;
    this.maxSampleCount = maxSampleCount;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.parameterBuffer = null;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({
        label: "GGE ReSTIR Path Reservoir Selection",
        code: selectShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR Path Reservoir Selection Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR Path Reservoir Selection Parameters",
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      return this;
    })();
    try {
      return await this.pipelinePromise;
    } catch (error) {
      this.pipelinePromise = null;
      this.pipeline = null;
      this.parameterBuffer?.destroy();
      this.parameterBuffer = null;
      throw error;
    }
  }

  async dispatch({ candidateBuffer, reservoirBuffer, pixelCount, candidatesPerPixel, frameIndex = 0 } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    for (const [label, value] of [["pixelCount", pixelCount], ["candidatesPerPixel", candidatesPerPixel]]) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
        throw new RangeError("ReSTIR path " + label + " must be a positive uint32.");
      }
    }
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 0xffffffff) {
      throw new RangeError("ReSTIR path frameIndex must be a uint32.");
    }
    const candidateCount = pixelCount * candidatesPerPixel;
    requireBuffer(this.device, candidateBuffer, candidateCount * RESTIR_PATH_CANDIDATE_STRIDE_BYTES, "candidate");
    requireBuffer(this.device, reservoirBuffer, pixelCount * RESTIR_PATH_RESERVOIR_STRIDE_BYTES, "reservoir");
    if (pixelCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("ReSTIR path pixel count exceeds the compute dispatch limit.");
    }
    this.device.queue.writeBuffer(this.parameterBuffer, 0, new Uint32Array([
      pixelCount, candidatesPerPixel, this.maxSampleCount, frameIndex
    ]));
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR Path Reservoir Selection Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: candidateBuffer } },
        { binding: 1, resource: { buffer: reservoirBuffer } },
        { binding: 2, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR Path Reservoir Selection" });
    const compute = encoder.beginComputePass({ label: "Weighted Path Candidate Reservoir Sampling" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(pixelCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return reservoirBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirPathReservoirSelectPass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.parameterBuffer?.destroy();
    this.parameterBuffer = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.device = null;
    this.disposed = true;
  }
}
