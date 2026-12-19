import candidateRayShader from "../../shaders/restir-path-candidate-rays.wgsl?raw";

export const RESTIR_PATH_RAY_STRIDE_BYTES = 32;

function requireBuffer(device, buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes ||
      bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
    throw new RangeError("ReSTIR path " + label + " GPUBuffer is missing or too small.");
  }
}

export class RestirPathCandidateRayPass {
  constructor(device, { rayBias = 0.001 } = {}) {
    if (!device) throw new TypeError("RestirPathCandidateRayPass requires a GPUDevice.");
    if (!Number.isFinite(rayBias) || rayBias < 1e-6 || rayBias > 0.1) {
      throw new RangeError("ReSTIR path ray bias must be in [1e-6, 0.1].");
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
        label: "GGE ReSTIR Path Candidate Ray Generation",
        code: candidateRayShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR Path Candidate Ray Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR Path Ray Parameters",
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

  async dispatch({ surfaceBuffer, rayBuffer, pixelCount, candidatesPerPixel, frameIndex = 0 } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    for (const [label, value] of [["pixelCount", pixelCount], ["candidatesPerPixel", candidatesPerPixel]]) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
        throw new RangeError("ReSTIR path " + label + " must be a positive uint32.");
      }
    }
    if (candidatesPerPixel > 64 ||
        !Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 0xffffffff) {
      throw new RangeError("ReSTIR path candidate count or frame index is invalid.");
    }
    const candidateCount = pixelCount * candidatesPerPixel;
    const surfaceBytes = pixelCount * 64;
    const rayBytes = candidateCount * RESTIR_PATH_RAY_STRIDE_BYTES;
    requireBuffer(this.device, surfaceBuffer, surfaceBytes, "surface");
    requireBuffer(this.device, rayBuffer, rayBytes, "candidate ray");
    if (candidateCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("ReSTIR path candidate count exceeds the compute dispatch limit.");
    }
    const data = new ArrayBuffer(16);
    new Uint32Array(data).set([pixelCount, candidatesPerPixel, frameIndex, 0]);
    new Float32Array(data)[3] = this.rayBias;
    this.device.queue.writeBuffer(this.parameterBuffer, 0, data);
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR Path Candidate Rays Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: surfaceBuffer } },
        { binding: 1, resource: { buffer: rayBuffer } },
        { binding: 2, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR Path Candidate Rays" });
    const compute = encoder.beginComputePass({ label: "Cosine Hemisphere Path Sampling" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(candidateCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return rayBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirPathCandidateRayPass has been disposed.");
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
