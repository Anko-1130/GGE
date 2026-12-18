import blurShader from "../../shaders/vsm-blur.wgsl?raw";
import { createVSMParameters } from "./VSMConfig.js";

const WORKGROUP_SIZE = 8;

export class VSMBlurPass {
  constructor(device, options = {}) {
    if (!device) throw new TypeError("VSMBlurPass requires a GPUDevice.");
    this.device = device;
    this.options = createVSMParameters(options);
    this.horizontalPipeline = null;
    this.verticalPipeline = null;
    this.pipelinePromise = null;
    this.kernelBuffer = null;
    this.configurationBuffer = null;
    this.intermediate = null;
    this.width = 0;
    this.height = 0;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.horizontalPipeline && this.verticalPipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({ label: "GGE Variance Shadow Gaussian Blur", code: blurShader });
      const [horizontal, vertical] = await Promise.all([
        this.device.createComputePipelineAsync({
          label: "GGE VSM Horizontal Blur",
          layout: "auto",
          compute: { module, entryPoint: "blurHorizontal" }
        }),
        this.device.createComputePipelineAsync({
          label: "GGE VSM Vertical Blur",
          layout: "auto",
          compute: { module, entryPoint: "blurVertical" }
        })
      ]);
      this.horizontalPipeline = horizontal;
      this.verticalPipeline = vertical;
      this.kernelBuffer = this.device.createBuffer({
        label: "GGE VSM Gaussian Weights",
        size: 64,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      });
      this.device.queue.writeBuffer(this.kernelBuffer, 0, this.options.weights);
      this.configurationBuffer = this.device.createBuffer({
        label: "GGE VSM Blur Configuration",
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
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

  async blur(inputTexture, outputTexture) {
    this.#assertActive();
    await this.initialize();
    if (!inputTexture?.createView || !outputTexture?.createView) {
      throw new TypeError("VSM blur input and output must be GPU textures.");
    }
    if (inputTexture === outputTexture) throw new Error("VSM blur requires distinct input and output textures.");
    if (inputTexture.format !== "rgba16float" || outputTexture.format !== "rgba16float") {
      throw new TypeError("VSM blur input and output textures must use rgba16float.");
    }
    const width = inputTexture.width;
    const height = inputTexture.height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        outputTexture.width !== width || outputTexture.height !== height) {
      throw new RangeError("VSM blur input/output dimensions must match and be positive.");
    }
    if (width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("VSM blur dimensions exceed maxTextureDimension2D.");
    }
    this.#ensureIntermediate(width, height);
    this.device.queue.writeBuffer(this.configurationBuffer, 0, new Uint32Array([width, height, this.options.radius, 0]));

    const horizontalBindGroup = this.device.createBindGroup({
      label: "GGE VSM Horizontal Bind Group",
      layout: this.horizontalPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: inputTexture.createView() },
        { binding: 1, resource: this.intermediate.createView() },
        { binding: 2, resource: { buffer: this.kernelBuffer } },
        { binding: 3, resource: { buffer: this.configurationBuffer } }
      ]
    });
    const verticalBindGroup = this.device.createBindGroup({
      label: "GGE VSM Vertical Bind Group",
      layout: this.verticalPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.intermediate.createView() },
        { binding: 1, resource: outputTexture.createView() },
        { binding: 2, resource: { buffer: this.kernelBuffer } },
        { binding: 3, resource: { buffer: this.configurationBuffer } }
      ]
    });

    const encoder = this.device.createCommandEncoder({ label: "GGE VSM Separable Blur" });
    const horizontalPass = encoder.beginComputePass({ label: "VSM Horizontal Gaussian" });
    horizontalPass.setPipeline(this.horizontalPipeline);
    horizontalPass.setBindGroup(0, horizontalBindGroup);
    horizontalPass.dispatchWorkgroups(Math.ceil(width / WORKGROUP_SIZE), Math.ceil(height / WORKGROUP_SIZE));
    horizontalPass.end();

    const verticalPass = encoder.beginComputePass({ label: "VSM Vertical Gaussian" });
    verticalPass.setPipeline(this.verticalPipeline);
    verticalPass.setBindGroup(0, verticalBindGroup);
    verticalPass.dispatchWorkgroups(Math.ceil(width / WORKGROUP_SIZE), Math.ceil(height / WORKGROUP_SIZE));
    verticalPass.end();

    this.device.queue.submit([encoder.finish()]);
    return outputTexture;
  }

  #ensureIntermediate(width, height) {
    if (this.intermediate && this.width === width && this.height === height) return;
    this.intermediate?.destroy();
    this.width = width;
    this.height = height;
    this.intermediate = this.device.createTexture({
      label: "GGE VSM Blur Intermediate",
      size: { width, height, depthOrArrayLayers: 1 },
      format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
    });
  }

  #assertActive() {
    if (this.disposed) throw new Error("VSMBlurPass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.intermediate?.destroy();
    this.kernelBuffer?.destroy();
    this.configurationBuffer?.destroy();
    this.intermediate = null;
    this.kernelBuffer = null;
    this.configurationBuffer = null;
    this.horizontalPipeline = null;
    this.verticalPipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}