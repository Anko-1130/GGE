import visibilityShader from "../../shaders/restir-path-visibility-rays.wgsl?raw";
import { RESTIR_SURFACE_STRIDE_BYTES } from "./RestirCandidateLayout.js";
import { RESTIR_PATH_RESERVOIR_STRIDE_BYTES } from "./RestirPathReservoirSelectPass.js";
import { RESTIR_PATH_RAY_STRIDE_BYTES } from "./RestirPathCandidateRayPass.js";

function requireBuffer(device, buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes ||
      bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
    throw new RangeError("ReSTIR path visibility " + label + " GPUBuffer is missing or too small.");
  }
}

export class RestirPathVisibilityPass {
  constructor(device, { rayBias = 0.001 } = {}) {
    if (!device) throw new TypeError("RestirPathVisibilityPass requires a GPUDevice.");
    if (!Number.isFinite(rayBias) || rayBias < 1e-6 || rayBias > 0.1) {
      throw new RangeError("ReSTIR path visibility bias must be in [1e-6, 0.1].");
    }
    this.device = device;
    this.rayBias = rayBias;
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
        label: "GGE ReSTIR Path Visibility Rays",
        code: visibilityShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR Path Visibility Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR Path Visibility Parameters",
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

  async dispatch({ surfaceBuffer, reservoirBuffer, visibilityRayBuffer, pixelCount } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    if (!Number.isSafeInteger(pixelCount) || pixelCount < 1 || pixelCount > 0xffffffff) {
      throw new RangeError("ReSTIR path visibility pixelCount must be a positive uint32.");
    }
    requireBuffer(this.device, surfaceBuffer, pixelCount * RESTIR_SURFACE_STRIDE_BYTES, "surface");
    requireBuffer(this.device, reservoirBuffer, pixelCount * RESTIR_PATH_RESERVOIR_STRIDE_BYTES, "reservoir");
    requireBuffer(this.device, visibilityRayBuffer, pixelCount * RESTIR_PATH_RAY_STRIDE_BYTES, "ray");
    if (pixelCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("ReSTIR path visibility pixel count exceeds the compute dispatch limit.");
    }
    const data = new ArrayBuffer(16);
    new Uint32Array(data).set([pixelCount, 0, 0, 0]);
    new Float32Array(data)[1] = this.rayBias;
    this.device.queue.writeBuffer(this.parameterBuffer, 0, data);
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR Path Visibility Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: surfaceBuffer } },
        { binding: 1, resource: { buffer: reservoirBuffer } },
        { binding: 2, resource: { buffer: visibilityRayBuffer } },
        { binding: 3, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR Path Visibility" });
    const compute = encoder.beginComputePass({ label: "Path Reservoir Segment Occlusion Rays" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(pixelCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return visibilityRayBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirPathVisibilityPass has been disposed.");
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
