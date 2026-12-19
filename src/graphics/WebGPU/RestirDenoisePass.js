import denoiseShader from "../../shaders/restir-denoise.wgsl?raw";
import { RESTIR_SURFACE_STRIDE_BYTES } from "./RestirCandidateLayout.js";

function requireBuffer(buffer, size, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < size) {
    throw new RangeError("ReSTIR denoise " + label + " GPUBuffer is missing or too small.");
  }
}

export class RestirDenoisePass {
  constructor(device, { historyWeight = 0.88 } = {}) {
    if (!device) throw new TypeError("RestirDenoisePass requires a GPUDevice.");
    if (!Number.isFinite(historyWeight) || historyWeight < 0 || historyWeight > 0.98) {
      throw new RangeError("ReSTIR denoise historyWeight must be in [0, 0.98].");
    }
    this.device = device;
    this.historyWeight = historyWeight;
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
        label: "GGE ReSTIR Temporal Spatial Denoising",
        code: denoiseShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR Denoise Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR Denoise Parameters",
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
    currentRadianceBuffer,
    historyRadianceBuffer,
    reprojectedPixelBuffer,
    surfaceBuffer,
    outputRadianceBuffer,
    width,
    height,
    frameIndex = 0
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    if (!Number.isSafeInteger(width) || width < 1 || width > this.device.limits.maxTextureDimension2D ||
        !Number.isSafeInteger(height) || height < 1 || height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("ReSTIR denoise dimensions exceed the GPU 2D limits.");
    }
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 0xffffffff) {
      throw new RangeError("ReSTIR denoise frameIndex must be a uint32.");
    }
    const pixelCount = width * height;
    const sizes = [
      ["current radiance", currentRadianceBuffer, pixelCount * 16],
      ["history radiance", historyRadianceBuffer, pixelCount * 16],
      ["reprojection map", reprojectedPixelBuffer, pixelCount * 4],
      ["surface", surfaceBuffer, pixelCount * RESTIR_SURFACE_STRIDE_BYTES],
      ["output radiance", outputRadianceBuffer, pixelCount * 16]
    ];
    for (const [label, buffer, bytes] of sizes) {
      if (!Number.isSafeInteger(bytes) || bytes > this.device.limits.maxStorageBufferBindingSize ||
          bytes > this.device.limits.maxBufferSize) {
        throw new RangeError("ReSTIR denoise " + label + " buffer exceeds the active GPU limit.");
      }
      requireBuffer(buffer, bytes, label);
    }
    this.device.queue.writeBuffer(this.parameterBuffer, 0, new Uint32Array([
      width, height, frameIndex, 0
    ]));
    const parameters = new ArrayBuffer(16);
    const uints = new Uint32Array(parameters);
    const floats = new Float32Array(parameters);
    uints[0] = width;
    uints[1] = height;
    uints[2] = frameIndex;
    floats[3] = this.historyWeight;
    this.device.queue.writeBuffer(this.parameterBuffer, 0, parameters);
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR Denoise Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: currentRadianceBuffer } },
        { binding: 1, resource: { buffer: historyRadianceBuffer } },
        { binding: 2, resource: { buffer: reprojectedPixelBuffer } },
        { binding: 3, resource: { buffer: surfaceBuffer } },
        { binding: 4, resource: { buffer: outputRadianceBuffer } },
        { binding: 5, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR Denoise" });
    const compute = encoder.beginComputePass({ label: "Temporal Clamped Bilateral Filter" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return outputRadianceBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirDenoisePass has been disposed.");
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
