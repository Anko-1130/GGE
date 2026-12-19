import dofShader from "../../shaders/physical-depth-of-field.wgsl?raw";
import { createPhysicalCameraModel } from "./PhysicalCameraModel.js";

function validateDimension(value, name, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new RangeError(name + " must be a positive integer within the device texture limit.");
  }
}

export class PhysicalDepthOfFieldPass {
  constructor(device, {
    width,
    height,
    camera = {},
    maxBlurRadiusPixels = 16,
    sampleCount = 24
  } = {}) {
    if (!device) throw new TypeError("PhysicalDepthOfFieldPass requires a GPUDevice.");
    this.device = device;
    this.width = width;
    this.height = height;
    this.cameraOptions = { ...camera, imageHeightPixels: height };
    this.camera = createPhysicalCameraModel(this.cameraOptions);
    if (!Number.isFinite(maxBlurRadiusPixels) || maxBlurRadiusPixels < 0 || maxBlurRadiusPixels > 64) {
      throw new RangeError("Maximum physical DoF blur radius must be in [0, 64] pixels.");
    }
    if (!Number.isSafeInteger(sampleCount) || sampleCount < 8 || sampleCount > 64) {
      throw new RangeError("Physical DoF sample count must be an integer in [8, 64].");
    }
    validateDimension(width, "DoF width", device.limits.maxTextureDimension2D);
    validateDimension(height, "DoF height", device.limits.maxTextureDimension2D);
    this.maxBlurRadiusPixels = maxBlurRadiusPixels;
    this.sampleCount = sampleCount;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.parameterBuffer = null;
    this.outputTexture = null;
    this.disposed = false;
    this.#createOutputTexture();
  }

  #createOutputTexture() {
    this.outputTexture = this.device.createTexture({
      label: "GGE Physical Depth of Field Output",
      size: { width: this.width, height: this.height, depthOrArrayLayers: 1 },
      format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
    });
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({
        label: "GGE Physical Depth of Field",
        code: dofShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Physical Depth of Field Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      const parameterBuffer = this.device.createBuffer({
        label: "GGE Physical DoF Parameters",
        size: 48,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      this.pipeline = pipeline;
      this.parameterBuffer = parameterBuffer;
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

  setCameraOptions(options = {}) {
    this.#assertActive();
    if (!options || typeof options !== "object" || Array.isArray(options)) {
      throw new TypeError("Physical camera options must be an object.");
    }
    const nextOptions = {
      ...this.cameraOptions,
      ...options,
      imageHeightPixels: this.height
    };
    const nextCamera = createPhysicalCameraModel(nextOptions);
    this.cameraOptions = nextOptions;
    this.camera = nextCamera;
    return nextCamera;
  }

  resize(width, height) {
    this.#assertActive();
    validateDimension(width, "DoF width", this.device.limits.maxTextureDimension2D);
    validateDimension(height, "DoF height", this.device.limits.maxTextureDimension2D);
    if (width === this.width && height === this.height) return this.outputTexture;
    const nextCameraOptions = { ...this.cameraOptions, imageHeightPixels: height };
    const nextCamera = createPhysicalCameraModel(nextCameraOptions);
    const replacement = this.device.createTexture({
      label: "GGE Physical Depth of Field Output",
      size: { width, height, depthOrArrayLayers: 1 },
      format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
    });
    const previous = this.outputTexture;
    this.width = width;
    this.height = height;
    this.cameraOptions = nextCameraOptions;
    this.camera = nextCamera;
    this.outputTexture = replacement;
    previous?.destroy();
    return this.outputTexture;
  }

  async dispatch({ colorTexture, linearViewDepthTexture } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    for (const [label, texture] of [
      ["HDR color", colorTexture],
      ["linear view depth", linearViewDepthTexture]
    ]) {
      if (!texture || typeof texture.createView !== "function" ||
          texture.width !== this.width || texture.height !== this.height) {
        throw new TypeError("Physical DoF " + label + " texture must match the configured render size.");
      }
    }

    const parameterData = new ArrayBuffer(48);
    const uints = new Uint32Array(parameterData);
    const floats = new Float32Array(parameterData);
    uints.set([
      this.width,
      this.height,
      this.camera.apertureBlades,
      this.sampleCount
    ]);
    floats[4] = this.camera.focalLengthMm;
    floats[5] = this.camera.focusDistanceMeters * 1000;
    floats[6] = this.camera.fNumber;
    floats[7] = this.camera.sensorHeightMm;
    floats[8] = this.camera.imageHeightPixels;
    floats[9] = this.maxBlurRadiusPixels;
    floats[10] = this.camera.apertureRotationRadians;
    floats[11] = this.camera.anamorphicSqueeze;
    this.device.queue.writeBuffer(this.parameterBuffer, 0, parameterData);

    const bindGroup = this.device.createBindGroup({
      label: "GGE Physical DoF Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: colorTexture.createView() },
        { binding: 1, resource: linearViewDepthTexture.createView() },
        { binding: 2, resource: this.outputTexture.createView() },
        { binding: 3, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Physical DoF" });
    const pass = encoder.beginComputePass({ label: "Aperture-Shaped Depth of Field" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(this.width / 8), Math.ceil(this.height / 8), 1);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.outputTexture;
  }

  #assertActive() {
    if (this.disposed) throw new Error("PhysicalDepthOfFieldPass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.outputTexture?.destroy();
    this.parameterBuffer?.destroy();
    this.outputTexture = null;
    this.parameterBuffer = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}
