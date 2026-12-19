import multiScatteringShader from "../../shaders/atmosphere-multi-scattering.wgsl?raw";
import { createAtmosphereModel } from "./AtmosphereModel.js";

const WORKGROUP_SIZE = 8;

function validateOptions(options) {
  const solarIrradiance = options.solarIrradiance ?? 20;
  const mieG = options.mieG ?? 0.8;
  const directionSamples = options.directionSamples ?? 48;
  const pathSteps = options.pathSteps ?? 12;
  if (!Number.isFinite(solarIrradiance) || solarIrradiance < 0) {
    throw new RangeError("Multiple-scattering solar irradiance must be non-negative.");
  }
  if (!Number.isFinite(mieG) || mieG < 0 || mieG > 0.98) {
    throw new RangeError("Multiple-scattering Mie anisotropy must be in [0, 0.98].");
  }
  if (!Number.isInteger(directionSamples) || directionSamples < 8 || directionSamples > 128) {
    throw new RangeError("Multiple-scattering directionSamples must be in [8, 128].");
  }
  if (!Number.isInteger(pathSteps) || pathSteps < 4 || pathSteps > 32) {
    throw new RangeError("Multiple-scattering pathSteps must be in [4, 32].");
  }
  return Object.freeze({ solarIrradiance, mieG, directionSamples, pathSteps });
}

export class AtmosphereMultiScatteringLUT {
  constructor(device, atmosphereModel = {}, options = {}) {
    if (!device) throw new TypeError("AtmosphereMultiScatteringLUT requires a GPUDevice.");
    this.device = device;
    this.model = createAtmosphereModel(atmosphereModel);
    this.options = validateOptions(options);
    this.pipeline = null;
    this.pipelinePromise = null;
    this.uniformBuffer = null;
    this.sampler = null;
    this.texture = null;
    this.width = 0;
    this.height = 0;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({
        label: "GGE Atmosphere Multiple Scattering",
        code: multiScatteringShader
      });
      this.pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Atmosphere Multiple Scattering Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.uniformBuffer = this.device.createBuffer({
        label: "GGE Atmosphere Multiple Scattering Parameters",
        size: 96,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      this.sampler = this.device.createSampler({
        label: "GGE Multiple Scattering Transmittance Sampler",
        addressModeU: "clamp-to-edge",
        addressModeV: "clamp-to-edge",
        magFilter: "linear",
        minFilter: "linear",
        mipmapFilter: "nearest"
      });
      return this;
    })();
    try {
      return await this.pipelinePromise;
    } catch (error) {
      this.pipelinePromise = null;
      throw error;
    }
  }

  setOptions(options = {}) {
    this.#assertActive();
    if (!options || typeof options !== "object" || Array.isArray(options)) {
      throw new TypeError("Multiple-scattering options must be an object.");
    }
    this.options = validateOptions({ ...this.options, ...options });
    return this.options;
  }

  async generate(transmittanceTexture, width = 64, height = 32) {
    this.#assertActive();
    await this.initialize();
    if (!transmittanceTexture?.createView || transmittanceTexture.format !== "rgba16float") {
      throw new TypeError("Multiple-scattering LUT requires an rgba16float transmittance LUT.");
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 8 ||
        width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("Multiple-scattering LUT dimensions are outside the device texture limits.");
    }
    const model = this.model;
    const options = this.options;
    const data = new ArrayBuffer(96);
    new Float32Array(data, 0, 20).set([
      model.groundRadius, model.atmosphereRadius, model.rayleighScaleHeight, model.mieScaleHeight,
      ...model.rayleighScattering, model.mieScattering,
      options.solarIrradiance, options.mieG, 0, 0,
      ...model.ozoneAbsorption, 0,
      model.ozonePeakAltitude, model.ozoneHalfWidth, model.mieAbsorption, 0
    ]);
    new Uint32Array(data, 80, 4).set([
      options.directionSamples,
      options.pathSteps,
      width,
      height
    ]);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, data);

    if (!this.texture || this.width !== width || this.height !== height) {
      this.texture?.destroy();
      this.width = width;
      this.height = height;
      this.texture = this.device.createTexture({
        label: "GGE Atmosphere Multiple Scattering LUT",
        size: { width, height, depthOrArrayLayers: 1 },
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC
      });
    }
    const bindGroup = this.device.createBindGroup({
      label: "GGE Atmosphere Multiple Scattering Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.texture.createView() },
        { binding: 1, resource: transmittanceTexture.createView() },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: { buffer: this.uniformBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Atmosphere Multiple Scattering LUT" });
    const computePass = encoder.beginComputePass({ label: "Integrate High-Order Atmospheric Scattering Source" });
    computePass.setPipeline(this.pipeline);
    computePass.setBindGroup(0, bindGroup);
    computePass.dispatchWorkgroups(Math.ceil(width / WORKGROUP_SIZE), Math.ceil(height / WORKGROUP_SIZE));
    computePass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.texture;
  }

  async readback() {
    this.#assertActive();
    if (!this.texture) throw new Error("Generate the multiple-scattering LUT before readback.");
    const bytesPerRow = Math.ceil(this.width * 8 / 256) * 256;
    const staging = this.device.createBuffer({
      label: "GGE Multiple Scattering Readback",
      size: bytesPerRow * this.height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Multiple Scattering Readback" });
    encoder.copyTextureToBuffer(
      { texture: this.texture },
      { buffer: staging, bytesPerRow, rowsPerImage: this.height },
      { width: this.width, height: this.height, depthOrArrayLayers: 1 }
    );
    this.device.queue.submit([encoder.finish()]);
    try {
      await staging.mapAsync(GPUMapMode.READ);
      const source = new Uint16Array(staging.getMappedRange());
      const result = new Uint16Array(this.width * this.height * 4);
      const stride = bytesPerRow / 2;
      for (let row = 0; row < this.height; row += 1) {
        result.set(source.subarray(row * stride, row * stride + this.width * 4), row * this.width * 4);
      }
      return result;
    } finally {
      if (staging.mapState === "mapped") staging.unmap();
      staging.destroy();
    }
  }

  #assertActive() {
    if (this.disposed) throw new Error("AtmosphereMultiScatteringLUT has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.texture?.destroy();
    this.uniformBuffer?.destroy();
    this.texture = null;
    this.uniformBuffer = null;
    this.sampler = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}
