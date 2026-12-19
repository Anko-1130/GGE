import transmittanceShader from "../../shaders/atmosphere-transmittance.wgsl?raw";
import { createAtmosphereModel } from "./AtmosphereModel.js";

const WORKGROUP_SIZE = 8;

export class AtmosphereTransmittanceLUT {
  constructor(device, model = {}) {
    if (!device) throw new TypeError("AtmosphereTransmittanceLUT requires a GPUDevice.");
    this.device = device;
    this.model = createAtmosphereModel(model);
    this.pipeline = null;
    this.pipelinePromise = null;
    this.uniformBuffer = null;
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
        label: "GGE Physical Atmosphere Transmittance",
        code: transmittanceShader
      });
      this.pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Atmosphere Transmittance Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.uniformBuffer = this.device.createBuffer({
        label: "GGE Atmosphere Parameters",
        size: 80,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      const model = this.model;
      const uniforms = new ArrayBuffer(80);
      new Float32Array(uniforms, 0, 16).set([
        model.groundRadius,
        model.atmosphereRadius,
        model.rayleighScaleHeight,
        model.mieScaleHeight,
        ...model.rayleighScattering,
        model.mieScattering,
        ...model.ozoneAbsorption,
        0,
        model.ozonePeakAltitude,
        model.ozoneHalfWidth,
        model.mieAbsorption,
        0
      ]);
      new Uint32Array(uniforms, 64, 4).set([0, 0, model.integrationSteps, 0]);
      this.device.queue.writeBuffer(this.uniformBuffer, 0, uniforms);
      return this;
    })();
    try {
      return await this.pipelinePromise;
    } catch (error) {
      this.pipelinePromise = null;
      throw error;
    }
  }

  async generate(width = 256, height = 64) {
    this.#assertActive();
    await this.initialize();
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 4) {
      throw new RangeError("Atmosphere LUT dimensions must be at least 16x4.");
    }
    if (width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("Atmosphere LUT dimensions exceed maxTextureDimension2D.");
    }
    if (!this.texture || this.width !== width || this.height !== height) {
      this.texture?.destroy();
      this.width = width;
      this.height = height;
      this.texture = this.device.createTexture({
        label: "GGE Atmosphere Transmittance LUT",
        size: { width, height, depthOrArrayLayers: 1 },
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC
      });
    }
    const bindGroup = this.device.createBindGroup({
      label: "GGE Atmosphere LUT Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.texture.createView() },
        { binding: 1, resource: { buffer: this.uniformBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Atmosphere Transmittance LUT" });
    const pass = encoder.beginComputePass({ label: "Integrate Rayleigh, Aerosol and Ozone Optical Depth" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(width / WORKGROUP_SIZE), Math.ceil(height / WORKGROUP_SIZE));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.texture;
  }

  async readback() {
    this.#assertActive();
    if (!this.texture) throw new Error("Generate the atmosphere LUT before readback.");
    const bytesPerPixel = 8;
    const bytesPerRow = Math.ceil((this.width * bytesPerPixel) / 256) * 256;
    const byteLength = bytesPerRow * this.height;
    const staging = this.device.createBuffer({
      label: "GGE Atmosphere LUT Readback",
      size: byteLength,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Atmosphere LUT Readback" });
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
      const sourceStride = bytesPerRow / 2;
      for (let row = 0; row < this.height; row += 1) {
        result.set(source.subarray(row * sourceStride, row * sourceStride + this.width * 4), row * this.width * 4);
      }
      return result;
    } finally {
      if (staging.mapState === "mapped") staging.unmap();
      staging.destroy();
    }
  }

  #assertActive() {
    if (this.disposed) throw new Error("AtmosphereTransmittanceLUT has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.texture?.destroy();
    this.uniformBuffer?.destroy();
    this.texture = null;
    this.uniformBuffer = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}