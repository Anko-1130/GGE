import reuseShader from "../../shaders/restir-temporal-spatial.wgsl?raw";
import { RESTIR_RESERVOIR_STRIDE_BYTES } from "./RestirReservoirLayout.js";
import { RESTIR_SURFACE_STRIDE_BYTES, RESTIR_LIGHT_STRIDE_BYTES } from "./RestirCandidateLayout.js";

function requireBuffer(buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes) {
    throw new RangeError("ReSTIR reuse " + label + " GPUBuffer is missing or too small.");
  }
}

export class RestirTemporalSpatialPass {
  constructor(device, { maxSampleCount = 32 } = {}) {
    if (!device) throw new TypeError("RestirTemporalSpatialPass requires a GPUDevice.");
    if (!Number.isSafeInteger(maxSampleCount) || maxSampleCount < 1 || maxSampleCount > 0xffffffff) {
      throw new RangeError("ReSTIR reuse maximum sample count must be a positive uint32.");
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
        label: "GGE ReSTIR Temporal and Spatial Reuse",
        code: reuseShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR Temporal Spatial Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR Temporal Spatial Parameters",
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
    currentReservoirBuffer,
    previousReservoirBuffer,
    reprojectedPixelBuffer,
    spatialNeighborBuffer,
    surfaceBuffer,
    lightBuffer,
    outputReservoirBuffer,
    pixelCount,
    lightCount,
    frameIndex = 0
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    for (const [label, value] of [["pixelCount", pixelCount], ["lightCount", lightCount]]) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
        throw new RangeError("ReSTIR reuse " + label + " must be a positive uint32.");
      }
    }
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 0xffffffff) {
      throw new RangeError("ReSTIR reuse frameIndex must be a uint32.");
    }
    const sizes = [
      ["current reservoirs", currentReservoirBuffer, pixelCount * RESTIR_RESERVOIR_STRIDE_BYTES],
      ["previous reservoirs", previousReservoirBuffer, pixelCount * RESTIR_RESERVOIR_STRIDE_BYTES],
      ["reprojection map", reprojectedPixelBuffer, pixelCount * 4],
      ["spatial neighbor map", spatialNeighborBuffer, pixelCount * 16],
      ["surfaces", surfaceBuffer, pixelCount * RESTIR_SURFACE_STRIDE_BYTES],
      ["lights", lightBuffer, lightCount * RESTIR_LIGHT_STRIDE_BYTES],
      ["output reservoirs", outputReservoirBuffer, pixelCount * RESTIR_RESERVOIR_STRIDE_BYTES]
    ];
    for (const [label, buffer, bytes] of sizes) {
      if (!Number.isSafeInteger(bytes) ||
          bytes > this.device.limits.maxStorageBufferBindingSize ||
          bytes > this.device.limits.maxBufferSize) {
        throw new RangeError("ReSTIR reuse " + label + " buffer exceeds the active GPU limit.");
      }
      requireBuffer(buffer, bytes, label);
    }
    if (pixelCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("ReSTIR reuse pixel count exceeds the compute dispatch limit.");
    }
    this.device.queue.writeBuffer(this.parameterBuffer, 0, new Uint32Array([
      pixelCount, lightCount, this.maxSampleCount, frameIndex
    ]));
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR Temporal Spatial Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: currentReservoirBuffer } },
        { binding: 1, resource: { buffer: previousReservoirBuffer } },
        { binding: 2, resource: { buffer: reprojectedPixelBuffer } },
        { binding: 3, resource: { buffer: spatialNeighborBuffer } },
        { binding: 4, resource: { buffer: surfaceBuffer } },
        { binding: 5, resource: { buffer: lightBuffer } },
        { binding: 6, resource: { buffer: outputReservoirBuffer } },
        { binding: 7, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR Temporal Spatial Reuse" });
    const compute = encoder.beginComputePass({ label: "Temporal Reprojection and Spatial Reservoir Reuse" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(pixelCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return outputReservoirBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirTemporalSpatialPass has been disposed.");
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
