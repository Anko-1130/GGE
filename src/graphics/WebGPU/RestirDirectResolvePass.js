import resolveShader from "../../shaders/restir-direct-resolve.wgsl?raw";
import { RESTIR_RESERVOIR_STRIDE_BYTES } from "./RestirReservoirLayout.js";
import { RESTIR_SURFACE_STRIDE_BYTES, RESTIR_LIGHT_STRIDE_BYTES } from "./RestirCandidateLayout.js";
import { SCENE_BVH_HIT_STRIDE_BYTES } from "./SceneBVHRayQueryPass.js";

function requireBuffer(buffer, size, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < size) {
    throw new RangeError("ReSTIR resolve " + label + " GPUBuffer is missing or too small.");
  }
}

export class RestirDirectResolvePass {
  constructor(device) {
    if (!device) throw new TypeError("RestirDirectResolvePass requires a GPUDevice.");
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
        label: "GGE ReSTIR Direct Lighting Resolve",
        code: resolveShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR Direct Resolve Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR Direct Resolve Parameters",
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
    reservoirBuffer,
    visibilityHitBuffer,
    radianceBuffer,
    pixelCount,
    lightCount
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    for (const [label, value] of [["pixelCount", pixelCount], ["lightCount", lightCount]]) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
        throw new RangeError("ReSTIR resolve " + label + " must be a positive uint32.");
      }
    }
    const sizes = [
      ["surface", surfaceBuffer, pixelCount * RESTIR_SURFACE_STRIDE_BYTES],
      ["light", lightBuffer, lightCount * RESTIR_LIGHT_STRIDE_BYTES],
      ["reservoir", reservoirBuffer, pixelCount * RESTIR_RESERVOIR_STRIDE_BYTES],
      ["visibility hit", visibilityHitBuffer, pixelCount * SCENE_BVH_HIT_STRIDE_BYTES],
      ["radiance", radianceBuffer, pixelCount * 16]
    ];
    for (const [label, buffer, bytes] of sizes) {
      if (!Number.isSafeInteger(bytes) || bytes > this.device.limits.maxStorageBufferBindingSize ||
          bytes > this.device.limits.maxBufferSize) {
        throw new RangeError("ReSTIR resolve " + label + " buffer exceeds the active GPU limit.");
      }
      requireBuffer(buffer, bytes, label);
    }
    if (pixelCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("ReSTIR resolve pixel count exceeds the compute dispatch limit.");
    }
    this.device.queue.writeBuffer(this.parameterBuffer, 0, new Uint32Array([
      pixelCount, lightCount, 0, 0
    ]));
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR Direct Resolve Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: surfaceBuffer } },
        { binding: 1, resource: { buffer: lightBuffer } },
        { binding: 2, resource: { buffer: reservoirBuffer } },
        { binding: 3, resource: { buffer: visibilityHitBuffer } },
        { binding: 4, resource: { buffer: radianceBuffer } },
        { binding: 5, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR Direct Resolve" });
    const compute = encoder.beginComputePass({ label: "Visibility-Aware Reservoir Shading" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(pixelCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return radianceBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirDirectResolvePass has been disposed.");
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
