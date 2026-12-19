import reservoirShader from "../../shaders/restir-reservoir.wgsl?raw";
import {
  RESTIR_CANDIDATE_STRIDE_BYTES,
  RESTIR_PIXEL_RANGE_STRIDE_BYTES,
  RESTIR_RESERVOIR_STRIDE_BYTES
} from "./RestirReservoirLayout.js";

function requireBuffer(buffer, size, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < size) {
    throw new RangeError(label + " GPUBuffer is missing or too small.");
  }
}

export class RestirReservoirPass {
  constructor(device, { maxSampleCount = 32 } = {}) {
    if (!device) throw new TypeError("RestirReservoirPass requires a GPUDevice.");
    if (!Number.isSafeInteger(maxSampleCount) || maxSampleCount < 1 || maxSampleCount > 0xffffffff) {
      throw new RangeError("ReSTIR maximum represented sample count must be a positive uint32.");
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
        label: "GGE ReSTIR Reservoir Resampling",
        code: reservoirShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR Reservoir Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR Parameters",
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

  async dispatch({
    candidateBuffer,
    pixelRangeBuffer,
    reservoirBuffer,
    pixelCount,
    candidateCount,
    frameIndex = 0
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    if (!Number.isSafeInteger(pixelCount) || pixelCount < 1) {
      throw new RangeError("ReSTIR pixel count must be a positive safe integer.");
    }
    if (!Number.isSafeInteger(candidateCount) || candidateCount < 0) {
      throw new RangeError("ReSTIR candidate count must be a non-negative safe integer.");
    }
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 0xffffffff) {
      throw new RangeError("ReSTIR frame index must be a uint32.");
    }
    const candidateBytes = candidateCount * RESTIR_CANDIDATE_STRIDE_BYTES;
    const rangeBytes = pixelCount * RESTIR_PIXEL_RANGE_STRIDE_BYTES;
    const reservoirBytes = pixelCount * RESTIR_RESERVOIR_STRIDE_BYTES;
    if (![candidateBytes, rangeBytes, reservoirBytes].every(Number.isSafeInteger)) {
      throw new RangeError("ReSTIR buffer byte size exceeds the safe integer range.");
    }
    requireBuffer(candidateBuffer, Math.max(RESTIR_CANDIDATE_STRIDE_BYTES, candidateBytes), "Candidate");
    requireBuffer(pixelRangeBuffer, rangeBytes, "Pixel range");
    requireBuffer(reservoirBuffer, reservoirBytes, "Output reservoir");
    if (pixelCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("ReSTIR pixel count exceeds the compute dispatch limit.");
    }
    for (const [label, size] of [
      ["candidate", Math.max(RESTIR_CANDIDATE_STRIDE_BYTES, candidateBytes)],
      ["pixel range", rangeBytes],
      ["output reservoir", reservoirBytes]
    ]) {
      if (size > this.device.limits.maxStorageBufferBindingSize || size > this.device.limits.maxBufferSize) {
        throw new RangeError("ReSTIR " + label + " buffer exceeds the active GPU limit.");
      }
    }
    const parameters = new Uint32Array([pixelCount, frameIndex, this.maxSampleCount, 0]);
    this.device.queue.writeBuffer(this.parameterBuffer, 0, parameters);
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR Reservoir Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: candidateBuffer } },
        { binding: 1, resource: { buffer: pixelRangeBuffer } },
        { binding: 2, resource: { buffer: reservoirBuffer } },
        { binding: 3, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR Reservoir Resampling" });
    const computePass = encoder.beginComputePass({ label: "GGE ReSTIR Reservoir Compute" });
    computePass.setPipeline(this.pipeline);
    computePass.setBindGroup(0, bindGroup);
    computePass.dispatchWorkgroups(Math.ceil(pixelCount / 64));
    computePass.end();
    this.device.queue.submit([encoder.finish()]);
    return reservoirBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirReservoirPass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.parameterBuffer?.destroy();
    this.parameterBuffer = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}
