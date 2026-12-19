import accumulateShader from "../../shaders/path-tracing-accumulate.wgsl?raw";

export class PathTracingAccumulatePass {
  constructor(device) {
    if (!device) throw new TypeError("PathTracingAccumulatePass requires a GPUDevice.");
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
        label: "GGE Progressive Linear HDR Path Tracing Accumulation",
        code: accumulateShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Path Tracing Accumulation Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE Path Tracing Accumulation Parameters",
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
    currentSampleBuffer,
    previousAverageBuffer,
    nextAverageBuffer,
    outputTexture,
    width,
    height,
    sampleCount
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    if (!Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1 ||
        width > this.device.limits.maxTextureDimension2D ||
        height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("Path tracing accumulation dimensions exceed the GPU limits.");
    }
    if (!Number.isSafeInteger(sampleCount) || sampleCount < 0 || sampleCount > 0xffffffff) {
      throw new RangeError("Path tracing accumulation sampleCount must be a uint32.");
    }
    const bytes = width * height * 16;
    for (const [label, buffer] of [
      ["current sample", currentSampleBuffer],
      ["previous average", previousAverageBuffer],
      ["next average", nextAverageBuffer]
    ]) {
      if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes ||
          bytes > this.device.limits.maxStorageBufferBindingSize ||
          bytes > this.device.limits.maxBufferSize) {
        throw new RangeError("Path tracing accumulation " + label + " buffer is missing or too small.");
      }
    }
    if (!outputTexture || outputTexture.width !== width || outputTexture.height !== height ||
        !(outputTexture.usage & GPUTextureUsage.STORAGE_BINDING) ||
        !(outputTexture.usage & GPUTextureUsage.TEXTURE_BINDING)) {
      throw new TypeError("Path tracing accumulation requires a matching rgba16float storage/sampled texture.");
    }
    this.device.queue.writeBuffer(this.parameterBuffer, 0, new Uint32Array([
      width, height, sampleCount, 0
    ]));
    const bindGroup = this.device.createBindGroup({
      label: "GGE Path Tracing Progressive Accumulation Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: currentSampleBuffer } },
        { binding: 1, resource: { buffer: previousAverageBuffer } },
        { binding: 2, resource: { buffer: nextAverageBuffer } },
        { binding: 3, resource: outputTexture.createView({ dimension: "2d" }) },
        { binding: 4, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Path Tracing Progressive Accumulation" });
    const compute = encoder.beginComputePass({ label: "HDR Monte Carlo Running Average" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return outputTexture;
  }

  #assertActive() {
    if (this.disposed) throw new Error("PathTracingAccumulatePass has been disposed.");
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
