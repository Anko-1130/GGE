import skyViewShader from "../../shaders/atmosphere-sky-view.wgsl?raw";
import { createAtmosphereModel } from "./AtmosphereModel.js";
import { createSkyViewParameters } from "./SkyViewConfig.js";

const WORKGROUP_SIZE = 8;

export class AtmosphereSkyViewLUT {
  constructor(device, atmosphereModel = {}, skyOptions = {}) {
    if (!device) throw new TypeError("AtmosphereSkyViewLUT requires a GPUDevice.");
    this.device = device;
    this.model = createAtmosphereModel(atmosphereModel);
    this.options = createSkyViewParameters(skyOptions);
    this.pipeline = null;
    this.pipelinePromise = null;
    this.uniformBuffer = null;
    this.transmittanceSampler = null;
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
        label: "GGE Rayleigh Mie Sky View",
        code: skyViewShader
      });
      this.pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Atmosphere Sky View Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.uniformBuffer = this.device.createBuffer({
        label: "GGE Atmosphere Sky View Parameters",
        size: 160,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      this.transmittanceSampler = this.device.createSampler({
        label: "GGE Atmosphere Transmittance Bilinear Sampler",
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
      throw new TypeError("Sky view options must be an object.");
    }
    this.options = createSkyViewParameters({ ...this.options, ...options });
    return this.options;
  }

  async generate(transmittanceTexture, multiScatteringTexture, width = 192, height = 108) {
    this.#assertActive();
    await this.initialize();
    if (!transmittanceTexture?.createView || transmittanceTexture.format !== "rgba16float") {
      throw new TypeError("Sky view requires an rgba16float transmittance LUT.");
    }
    if (!multiScatteringTexture?.createView || multiScatteringTexture.format !== "rgba16float") {
      throw new TypeError("Sky view requires an rgba16float multiple-scattering LUT.");
    }
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 8) {
      throw new RangeError("Sky view dimensions must be at least 16x8.");
    }
    if (width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("Sky view dimensions exceed maxTextureDimension2D.");
    }

    const model = this.model;
    const options = this.options;
    const uniformData = new ArrayBuffer(160);
    new Float32Array(uniformData, 0, 36).set([
      ...options.sunDirection, 0,
      model.groundRadius, model.atmosphereRadius, options.cameraAltitude, model.rayleighScaleHeight,
      ...model.rayleighScattering, model.mieScattering,
      model.mieScaleHeight, options.solarIrradiance, options.mieG, options.groundAlbedo,
      ...model.ozoneAbsorption, 0,
      model.ozonePeakAltitude, model.ozoneHalfWidth, model.mieAbsorption, 0,
      options.moonPhase, options.airglowIntensity, options.auroraIntensity, options.lightPollution,
      options.starIntensity, options.galacticIntensity, options.zodiacalIntensity, options.timeSeconds,
      ...options.solarSpectrum, 0
    ]);
    new Uint32Array(uniformData, 144, 4).set([
      options.integrationSteps,
      transmittanceTexture.width,
      transmittanceTexture.height,
      0
    ]);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniformData);

    if (!this.texture || this.width !== width || this.height !== height) {
      this.texture?.destroy();
      this.width = width;
      this.height = height;
      this.texture = this.device.createTexture({
        label: "GGE Atmosphere Sky View LUT",
        size: { width, height, depthOrArrayLayers: 1 },
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC
      });
    }

    const bindGroup = this.device.createBindGroup({
      label: "GGE Atmosphere Sky View Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.texture.createView() },
        { binding: 1, resource: transmittanceTexture.createView() },
        { binding: 2, resource: { buffer: this.uniformBuffer } },
        { binding: 3, resource: this.transmittanceSampler },
        { binding: 4, resource: multiScatteringTexture.createView() }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Atmosphere Sky View LUT" });
    const pass = encoder.beginComputePass({ label: "Integrate Single and Approximate Multiple Scattering" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(width / WORKGROUP_SIZE), Math.ceil(height / WORKGROUP_SIZE));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.texture;
  }

  async readback() {
    this.#assertActive();
    if (!this.texture) throw new Error("Generate the sky view LUT before readback.");
    const bytesPerPixel = 8;
    const bytesPerRow = Math.ceil(this.width * bytesPerPixel / 256) * 256;
    const staging = this.device.createBuffer({
      label: "GGE Sky View LUT Readback",
      size: bytesPerRow * this.height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Sky View LUT Readback" });
    encoder.copyTextureToBuffer(
      { texture: this.texture },
      { buffer: staging, bytesPerRow, rowsPerImage: this.height },
      { width: this.width, height: this.height, depthOrArrayLayers: 1 }
    );
    this.device.queue.submit([encoder.finish()]);
    try {
      await staging.mapAsync(GPUMapMode.READ);
      const source = new Uint16Array(staging.getMappedRange());
      const output = new Uint16Array(this.width * this.height * 4);
      const stride = bytesPerRow / 2;
      for (let y = 0; y < this.height; y += 1) {
        output.set(source.subarray(y * stride, y * stride + this.width * 4), y * this.width * 4);
      }
      return output;
    } finally {
      if (staging.mapState === "mapped") staging.unmap();
      staging.destroy();
    }
  }

  #assertActive() {
    if (this.disposed) throw new Error("AtmosphereSkyViewLUT has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.texture?.destroy();
    this.uniformBuffer?.destroy();
    this.texture = null;
    this.uniformBuffer = null;
    this.transmittanceSampler = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}