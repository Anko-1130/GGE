import diffractionShader from "../../shaders/physical-diffraction.wgsl?raw";

export const AIRY_KERNEL_RECORD_STRIDE_BYTES = 24;

function validateKernel(kernel, device) {
  if (!kernel || !(kernel.records instanceof Float32Array) ||
      !Number.isSafeInteger(kernel.sampleCount) || kernel.sampleCount < 1 ||
      kernel.strideBytes !== AIRY_KERNEL_RECORD_STRIDE_BYTES ||
      kernel.records.length !== kernel.sampleCount * 6) {
    throw new TypeError("Airy kernel must contain packed 24-byte Float32 records.");
  }
  if (kernel.records.byteLength > device.limits.maxStorageBufferBindingSize ||
      kernel.records.byteLength > device.limits.maxBufferSize) {
    throw new RangeError("Airy kernel exceeds the active GPU storage-buffer limit.");
  }

  const sums = [0, 0, 0];
  let radius = 0;
  for (let index = 0; index < kernel.sampleCount; index += 1) {
    const offset = index * 6;
    const x = kernel.records[offset];
    const y = kernel.records[offset + 1];
    const weights = [
      kernel.records[offset + 2],
      kernel.records[offset + 3],
      kernel.records[offset + 4]
    ];
    if (!Number.isInteger(x) || !Number.isInteger(y) ||
        !Number.isFinite(x) || !Number.isFinite(y) ||
        weights.some((weight) => !Number.isFinite(weight) || weight < 0) ||
        !Number.isFinite(kernel.records[offset + 5])) {
      throw new TypeError("Airy kernel records must contain integer offsets and finite non-negative RGB weights.");
    }
    for (let channel = 0; channel < 3; channel += 1) sums[channel] += weights[channel];
    radius = Math.max(radius, Math.abs(x), Math.abs(y));
  }
  if (sums.some((sum) => !Number.isFinite(sum) || sum <= 0)) {
    throw new RangeError("Each Airy PSF channel must have positive integrated energy.");
  }
  return Object.freeze({ sampleCount: kernel.sampleCount, radius });
}

function validateDimension(value, name, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new RangeError(name + " must be a positive integer within the GPU texture limit.");
  }
}

export class AiryDiffractionPass {
  constructor(device, {
    width,
    height,
    kernel
  } = {}) {
    if (!device) throw new TypeError("AiryDiffractionPass requires a GPUDevice.");
    validateDimension(width, "Airy width", device.limits.maxTextureDimension2D);
    validateDimension(height, "Airy height", device.limits.maxTextureDimension2D);
    this.device = device;
    this.width = width;
    this.height = height;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.parameterBuffer = null;
    this.kernelBuffer = null;
    this.outputTexture = null;
    this.kernelInfo = null;
    this.disposed = false;
    this.setKernel(kernel);
    this.#createOutputTexture();
  }

  #createOutputTexture() {
    this.outputTexture = this.device.createTexture({
      label: "GGE Physical Airy Diffraction Output",
      size: { width: this.width, height: this.height, depthOrArrayLayers: 1 },
      format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
    });
  }

  setKernel(kernel) {
    this.#assertActive();
    const info = validateKernel(kernel, this.device);
    const replacement = this.device.createBuffer({
      label: "GGE Chromatic Airy PSF Kernel",
      size: kernel.records.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    this.device.queue.writeBuffer(replacement, 0, kernel.records);
    const previous = this.kernelBuffer;
    this.kernelBuffer = replacement;
    this.kernelInfo = info;
    previous?.destroy();
    return info;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({
        label: "GGE Physical Airy Diffraction PSF",
        code: diffractionShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Physical Airy Diffraction Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      const parameters = this.device.createBuffer({
        label: "GGE Airy Diffraction Parameters",
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      this.pipeline = pipeline;
      this.parameterBuffer = parameters;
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

  resize(width, height) {
    this.#assertActive();
    validateDimension(width, "Airy width", this.device.limits.maxTextureDimension2D);
    validateDimension(height, "Airy height", this.device.limits.maxTextureDimension2D);
    if (width === this.width && height === this.height) return this.outputTexture;
    const replacement = this.device.createTexture({
      label: "GGE Physical Airy Diffraction Output",
      size: { width, height, depthOrArrayLayers: 1 },
      format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
    });
    const previous = this.outputTexture;
    this.width = width;
    this.height = height;
    this.outputTexture = replacement;
    previous?.destroy();
    return replacement;
  }

  async dispatch({ colorTexture } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    if (!colorTexture || typeof colorTexture.createView !== "function" ||
        colorTexture.width !== this.width || colorTexture.height !== this.height) {
      throw new TypeError("Airy diffraction input must be a scene-linear HDR color texture matching the output size.");
    }

    this.device.queue.writeBuffer(
      this.parameterBuffer,
      0,
      new Uint32Array([
        this.width,
        this.height,
        this.kernelInfo.sampleCount,
        this.kernelInfo.radius
      ])
    );
    const bindGroup = this.device.createBindGroup({
      label: "GGE Airy Diffraction Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: colorTexture.createView() },
        { binding: 1, resource: this.outputTexture.createView() },
        { binding: 2, resource: { buffer: this.kernelBuffer } },
        { binding: 3, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Physical Airy Diffraction" });
    const pass = encoder.beginComputePass({ label: "Chromatic Airy PSF Convolution" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(this.width / 8), Math.ceil(this.height / 8), 1);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.outputTexture;
  }

  #assertActive() {
    if (this.disposed) throw new Error("AiryDiffractionPass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.outputTexture?.destroy();
    this.kernelBuffer?.destroy();
    this.parameterBuffer?.destroy();
    this.outputTexture = null;
    this.kernelBuffer = null;
    this.parameterBuffer = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}
