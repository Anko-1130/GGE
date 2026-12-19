import resolveShader from "../../shaders/restir-path-resolve.wgsl?raw";
import { RESTIR_SURFACE_STRIDE_BYTES } from "./RestirCandidateLayout.js";
import { RESTIR_PATH_RESERVOIR_STRIDE_BYTES } from "./RestirPathReservoirSelectPass.js";
import { SCENE_BVH_HIT_STRIDE_BYTES } from "./SceneBVHRayQueryPass.js";

function requireBuffer(device, buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes ||
      bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
    throw new RangeError("ReSTIR path resolve " + label + " GPUBuffer is missing or too small.");
  }
}

export class RestirPathResolvePass {
  constructor(device) {
    if (!device) throw new TypeError("RestirPathResolvePass requires a GPUDevice.");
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
        label: "GGE ReSTIR Path Visibility Resolve",
        code: resolveShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR Path Resolve Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR Path Resolve Parameters",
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

  async dispatch({ surfaceBuffer, reservoirBuffer, visibilityHitBuffer, radianceBuffer, pixelCount } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    if (!Number.isSafeInteger(pixelCount) || pixelCount < 1 || pixelCount > 0xffffffff) {
      throw new RangeError("ReSTIR path resolve pixelCount must be a positive uint32.");
    }
    requireBuffer(this.device, surfaceBuffer, pixelCount * RESTIR_SURFACE_STRIDE_BYTES, "surface");
    requireBuffer(this.device, reservoirBuffer, pixelCount * RESTIR_PATH_RESERVOIR_STRIDE_BYTES, "reservoir");
    requireBuffer(this.device, visibilityHitBuffer, pixelCount * SCENE_BVH_HIT_STRIDE_BYTES, "visibility hit");
    requireBuffer(this.device, radianceBuffer, pixelCount * 16, "radiance");
    if (pixelCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("ReSTIR path resolve pixel count exceeds the compute dispatch limit.");
    }
    this.device.queue.writeBuffer(this.parameterBuffer, 0, new Uint32Array([pixelCount, 0, 0, 0]));
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR Path Resolve Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: surfaceBuffer } },
        { binding: 1, resource: { buffer: reservoirBuffer } },
        { binding: 2, resource: { buffer: visibilityHitBuffer } },
        { binding: 3, resource: { buffer: radianceBuffer } },
        { binding: 4, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR Path Resolve" });
    const compute = encoder.beginComputePass({ label: "Visible Path Reservoir Shading" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(pixelCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return radianceBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirPathResolvePass has been disposed.");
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
