import shadowRayShader from "../../shaders/restir-shadow-rays.wgsl?raw";
import { RESTIR_RESERVOIR_STRIDE_BYTES } from "./RestirReservoirLayout.js";
import { RESTIR_SURFACE_STRIDE_BYTES, RESTIR_LIGHT_STRIDE_BYTES } from "./RestirCandidateLayout.js";

function requireBuffer(buffer, size, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < size) {
    throw new RangeError("ReSTIR shadow ray " + label + " GPUBuffer is missing or too small.");
  }
}

export class RestirShadowRayPass {
  constructor(device, { rayBias = 0.001 } = {}) {
    if (!device) throw new TypeError("RestirShadowRayPass requires a GPUDevice.");
    if (!Number.isFinite(rayBias) || rayBias < 1e-6 || rayBias > 0.1) {
      throw new RangeError("ReSTIR shadow ray bias must be in [1e-6, 0.1].");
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
        label: "GGE ReSTIR Shadow Ray Generation",
        code: shadowRayShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR Shadow Ray Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR Shadow Ray Parameters",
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

  async dispatch({ surfaceBuffer, lightBuffer, reservoirBuffer, rayBuffer, pixelCount, lightCount } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    for (const [label, value] of [["pixelCount", pixelCount], ["lightCount", lightCount]]) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
        throw new RangeError("ReSTIR shadow ray " + label + " must be a positive uint32.");
      }
    }
    const sizes = [
      ["surface", surfaceBuffer, pixelCount * RESTIR_SURFACE_STRIDE_BYTES],
      ["light", lightBuffer, lightCount * RESTIR_LIGHT_STRIDE_BYTES],
      ["reservoir", reservoirBuffer, pixelCount * RESTIR_RESERVOIR_STRIDE_BYTES],
      ["ray", rayBuffer, pixelCount * 32]
    ];
    for (const [label, buffer, bytes] of sizes) {
      if (!Number.isSafeInteger(bytes) || bytes > this.device.limits.maxStorageBufferBindingSize ||
          bytes > this.device.limits.maxBufferSize) {
        throw new RangeError("ReSTIR shadow ray " + label + " buffer exceeds the active GPU limit.");
      }
      requireBuffer(buffer, bytes, label);
    }
    if (pixelCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("ReSTIR shadow ray pixel count exceeds the compute dispatch limit.");
    }
    const parameters = new ArrayBuffer(16);
    const uints = new Uint32Array(parameters);
    const floats = new Float32Array(parameters);
    uints[0] = pixelCount;
    uints[1] = lightCount;
    floats[2] = this.rayBias;
    this.device.queue.writeBuffer(this.parameterBuffer, 0, parameters);
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR Shadow Ray Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: surfaceBuffer } },
        { binding: 1, resource: { buffer: lightBuffer } },
        { binding: 2, resource: { buffer: reservoirBuffer } },
        { binding: 3, resource: { buffer: rayBuffer } },
        { binding: 4, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR Shadow Ray Generation" });
    const compute = encoder.beginComputePass({ label: "Selected Light Visibility Ray Generation" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(pixelCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return rayBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirShadowRayPass has been disposed.");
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
