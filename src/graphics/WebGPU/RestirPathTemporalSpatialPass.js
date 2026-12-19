import reuseShader from "../../shaders/restir-path-temporal-spatial.wgsl?raw";
import { RESTIR_SURFACE_STRIDE_BYTES } from "./RestirCandidateLayout.js";
import { RESTIR_PATH_RESERVOIR_STRIDE_BYTES } from "./RestirPathReservoirSelectPass.js";

function requireBuffer(device, buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes ||
      bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
    throw new RangeError("ReSTIR path reuse " + label + " GPUBuffer is missing or too small.");
  }
}

export class RestirPathTemporalSpatialPass {
  constructor(device, { maxSampleCount = 32 } = {}) {
    if (!device) throw new TypeError("RestirPathTemporalSpatialPass requires a GPUDevice.");
    if (!Number.isSafeInteger(maxSampleCount) || maxSampleCount < 1 || maxSampleCount > 0xffffffff) {
      throw new RangeError("ReSTIR path reuse maxSampleCount must be a positive uint32.");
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
        label: "GGE ReSTIR Path Temporal Spatial Reuse",
        code: reuseShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR Path Reuse Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR Path Reuse Parameters",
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
    outputReservoirBuffer,
    pixelCount,
    frameIndex = 0
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    if (!Number.isSafeInteger(pixelCount) || pixelCount < 1 || pixelCount > 0xffffffff ||
        !Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 0xffffffff) {
      throw new RangeError("ReSTIR path reuse pixel count or frame index is invalid.");
    }
    const sizes = [
      ["current reservoirs", currentReservoirBuffer, pixelCount * RESTIR_PATH_RESERVOIR_STRIDE_BYTES],
      ["previous reservoirs", previousReservoirBuffer, pixelCount * RESTIR_PATH_RESERVOIR_STRIDE_BYTES],
      ["reprojection map", reprojectedPixelBuffer, pixelCount * 4],
      ["spatial map", spatialNeighborBuffer, pixelCount * 16],
      ["surfaces", surfaceBuffer, pixelCount * RESTIR_SURFACE_STRIDE_BYTES],
      ["output reservoirs", outputReservoirBuffer, pixelCount * RESTIR_PATH_RESERVOIR_STRIDE_BYTES]
    ];
    for (const [label, buffer, bytes] of sizes) requireBuffer(this.device, buffer, bytes, label);
    if (pixelCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("ReSTIR path reuse pixel count exceeds the compute dispatch limit.");
    }
    this.device.queue.writeBuffer(this.parameterBuffer, 0, new Uint32Array([
      pixelCount, this.maxSampleCount, frameIndex, 0
    ]));
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR Path Reuse Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: currentReservoirBuffer } },
        { binding: 1, resource: { buffer: previousReservoirBuffer } },
        { binding: 2, resource: { buffer: reprojectedPixelBuffer } },
        { binding: 3, resource: { buffer: spatialNeighborBuffer } },
        { binding: 4, resource: { buffer: surfaceBuffer } },
        { binding: 5, resource: { buffer: outputReservoirBuffer } },
        { binding: 6, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR Path Temporal Spatial Reuse" });
    const compute = encoder.beginComputePass({ label: "Path Reservoir Target Reevaluation" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(pixelCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return outputReservoirBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirPathTemporalSpatialPass has been disposed.");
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
