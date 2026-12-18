import resolveShader from "../../shaders/taa-resolve.wgsl?raw";

export class TemporalResolvePass {
  constructor(device) {
    if (!device) throw new TypeError("TemporalResolvePass requires a GPUDevice.");
    this.device = device;
    this.pipeline = null;
    this.uniformBuffer = null;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    const module = this.device.createShaderModule({ label: "GGE Temporal Resolve", code: resolveShader });
    this.pipeline = await this.device.createComputePipelineAsync({
      label: "GGE TAA Resolve Pipeline",
      layout: "auto",
      compute: { module, entryPoint: "main" }
    });
    this.uniformBuffer = this.device.createBuffer({
      label: "GGE TAA Parameters",
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    return this;
  }

  async resolve({
    currentColor,
    historyColor,
    motionVectors,
    outputTexture,
    width,
    height,
    historyValid = true,
    historyWeight = 0.9
  }) {
    this.#assertActive();
    await this.initialize();
    for (const [name, texture] of Object.entries({ currentColor, historyColor, motionVectors, outputTexture })) {
      if (!texture?.createView) throw new TypeError(`TAA ${name} must be a GPUTexture.`);
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new RangeError("TAA dimensions must be positive integers.");
    }
    if (width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("TAA dimensions exceed maxTextureDimension2D.");
    }
    for (const [name, texture] of Object.entries({ currentColor, historyColor, motionVectors, outputTexture })) {
      if (texture.width !== width || texture.height !== height) {
        throw new RangeError(`TAA ${name} dimensions do not match the configured resolve size.`);
      }
    }
    if (outputTexture.format !== "rgba16float") {
      throw new TypeError("TAA output texture must use rgba16float to match the WGSL storage declaration.");
    }
    if (!Number.isFinite(historyWeight) || historyWeight < 0 || historyWeight > 0.97) {
      throw new RangeError("TAA history weight must be in [0, 0.97].");
    }

    const parameters = new ArrayBuffer(16);
    new Uint32Array(parameters, 0, 3).set([historyValid ? 1 : 0, 0, 0]);
    new Float32Array(parameters, 12, 1)[0] = historyWeight;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, parameters);

    const bindGroup = this.device.createBindGroup({
      label: "GGE TAA Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: currentColor.createView() },
        { binding: 1, resource: historyColor.createView() },
        { binding: 2, resource: motionVectors.createView() },
        { binding: 3, resource: outputTexture.createView() },
        { binding: 4, resource: { buffer: this.uniformBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE TAA Resolve" });
    const pass = encoder.beginComputePass({ label: "Temporal Anti-Aliasing" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return outputTexture;
  }

  #assertActive() {
    if (this.disposed) throw new Error("TemporalResolvePass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.uniformBuffer?.destroy();
    this.uniformBuffer = null;
    this.pipeline = null;
    this.disposed = true;
  }
}