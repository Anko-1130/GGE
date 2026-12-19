import candidateShader from "../../shaders/restir-direct-candidates.wgsl?raw";
import {
  RESTIR_CANDIDATE_STRIDE_BYTES,
  RESTIR_PIXEL_RANGE_STRIDE_BYTES
} from "./RestirReservoirLayout.js";
import { RESTIR_SURFACE_STRIDE_BYTES, RESTIR_LIGHT_STRIDE_BYTES } from "./RestirCandidateLayout.js";

function requireBuffer(buffer, size, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < size) {
    throw new RangeError("ReSTIR DI " + label + " GPUBuffer is missing or too small.");
  }
}

export class RestirDirectCandidatePass {
  constructor(device) {
    if (!device) throw new TypeError("RestirDirectCandidatePass requires a GPUDevice.");
    this.device = device;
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
        label: "GGE ReSTIR Direct Light Candidate Generation",
        code: candidateShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR DI Candidate Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR DI Candidate Parameters",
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
    surfaceBuffer,
    lightBuffer,
    candidateBuffer,
    pixelRangeBuffer,
    pixelCount,
    lightCount,
    candidatesPerPixel = 8,
    frameIndex = 0
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    for (const [label, value] of [
      ["pixelCount", pixelCount],
      ["lightCount", lightCount],
      ["candidatesPerPixel", candidatesPerPixel]
    ]) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
        throw new RangeError("ReSTIR DI " + label + " must be a positive uint32.");
      }
    }
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 0xffffffff) {
      throw new RangeError("ReSTIR DI frameIndex must be a uint32.");
    }
    const candidateCount = pixelCount * candidatesPerPixel;
    const surfaceBytes = pixelCount * RESTIR_SURFACE_STRIDE_BYTES;
    const lightBytes = lightCount * RESTIR_LIGHT_STRIDE_BYTES;
    const candidateBytes = candidateCount * RESTIR_CANDIDATE_STRIDE_BYTES;
    const rangeBytes = pixelCount * RESTIR_PIXEL_RANGE_STRIDE_BYTES;
    const sizes = [
      ["surface", surfaceBuffer, surfaceBytes],
      ["light", lightBuffer, lightBytes],
      ["candidate", candidateBuffer, candidateBytes],
      ["pixel range", pixelRangeBuffer, rangeBytes]
    ];
    for (const [label, buffer, bytes] of sizes) {
      if (!Number.isSafeInteger(bytes) ||
          bytes > this.device.limits.maxStorageBufferBindingSize ||
          bytes > this.device.limits.maxBufferSize) {
        throw new RangeError("ReSTIR DI " + label + " buffer exceeds the active GPU limit.");
      }
      requireBuffer(buffer, bytes, label);
    }
    if (pixelCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("ReSTIR DI pixel count exceeds the compute dispatch limit.");
    }
    this.device.queue.writeBuffer(this.parameterBuffer, 0, new Uint32Array([
      pixelCount, lightCount, candidatesPerPixel, frameIndex
    ]));
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR DI Candidate Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: surfaceBuffer } },
        { binding: 1, resource: { buffer: lightBuffer } },
        { binding: 2, resource: { buffer: candidateBuffer } },
        { binding: 3, resource: { buffer: pixelRangeBuffer } },
        { binding: 4, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR DI Candidate Generation" });
    const compute = encoder.beginComputePass({ label: "GPU Light Candidate Sampling" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(pixelCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return Object.freeze({ candidateBuffer, pixelRangeBuffer, candidateCount, pixelCount });
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirDirectCandidatePass has been disposed.");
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
