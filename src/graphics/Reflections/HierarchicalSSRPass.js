import ssrShader from "../../shaders/ssr-hiz.wgsl?raw";

const WORKGROUP_SIZE = 8;

export function createSSRParameters({
  maxDistance = 80,
  maxSteps = 96,
  thickness = 0.12,
  stride = 0.35,
  roughnessCutoff = 0.82
} = {}) {
  if (!Number.isFinite(maxDistance) || maxDistance <= 0) throw new RangeError("SSR maxDistance must be positive.");
  if (!Number.isInteger(maxSteps) || maxSteps < 8 || maxSteps > 512) throw new RangeError("SSR maxSteps must be from 8 to 512.");
  if (![thickness, stride].every(Number.isFinite) || thickness <= 0 || stride <= 0) {
    throw new RangeError("SSR thickness and stride must be finite and positive.");
  }
  if (!Number.isFinite(roughnessCutoff) || roughnessCutoff <= 0 || roughnessCutoff > 1) {
    throw new RangeError("SSR roughnessCutoff must be in (0, 1].");
  }
  return Object.freeze({ maxDistance, maxSteps, thickness, stride, roughnessCutoff });
}

export class HierarchicalSSRPass {
  constructor(device, options = {}) {
    if (!device) throw new TypeError("HierarchicalSSRPass requires a GPUDevice.");
    this.device = device;
    this.options = createSSRParameters(options);
    this.pipeline = null;
    this.pipelinePromise = null;
    this.uniformBuffer = null;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({ label: "GGE Hi-Z Screen Space Reflections", code: ssrShader });
      this.pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Hi-Z SSR Compute Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.uniformBuffer = this.device.createBuffer({
        label: "GGE SSR Parameters",
        size: 160,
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

  async render({
    depthPyramid,
    sceneColor,
    viewNormals,
    roughness,
    outputTexture,
    camera
  }) {
    this.#assertActive();
    await this.initialize();
    for (const [name, texture] of Object.entries({ depthPyramid, sceneColor, viewNormals, roughness, outputTexture })) {
      if (!texture?.createView) throw new TypeError(`SSR ${name} must be a GPUTexture.`);
    }
    if (!camera?.isCamera || !camera.projectionMatrix || !camera.projectionMatrixInverse) {
      throw new TypeError("SSR requires a camera with projection matrices.");
    }
    const width = depthPyramid.width;
    const height = depthPyramid.height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new RangeError("SSR depth pyramid has invalid dimensions.");
    }
    if (width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("SSR dimensions exceed maxTextureDimension2D.");
    }
    for (const [name, texture] of Object.entries({ sceneColor, viewNormals, roughness, outputTexture })) {
      if (texture.width !== width || texture.height !== height) {
        throw new RangeError(`SSR ${name} dimensions do not match the depth pyramid.`);
      }
    }
    if (outputTexture.format !== "rgba16float") {
      throw new TypeError("SSR output texture must use rgba16float.");
    }
    if (!Number.isInteger(depthPyramid.mipLevelCount) || depthPyramid.mipLevelCount < 1) {
      throw new TypeError("SSR depth pyramid must expose at least one mip level.");
    }
    camera.updateProjectionMatrix();

    const uniformData = new ArrayBuffer(160);
    new Float32Array(uniformData, 0, 16).set(camera.projectionMatrixInverse.elements);
    new Float32Array(uniformData, 64, 16).set(camera.projectionMatrix.elements);
    new Uint32Array(uniformData, 128, 4).set([width, height, depthPyramid.mipLevelCount, this.options.maxSteps]);
    new Float32Array(uniformData, 144, 4).set([
      this.options.maxDistance,
      this.options.thickness,
      this.options.stride,
      this.options.roughnessCutoff
    ]);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniformData);

    const bindGroup = this.device.createBindGroup({
      label: "GGE Hi-Z SSR Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: depthPyramid.createView({ dimension: "2d" }) },
        { binding: 1, resource: sceneColor.createView() },
        { binding: 2, resource: viewNormals.createView() },
        { binding: 3, resource: roughness.createView() },
        { binding: 4, resource: outputTexture.createView() },
        { binding: 5, resource: { buffer: this.uniformBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Hierarchical SSR" });
    const pass = encoder.beginComputePass({ label: "Screen Space Reflection Trace" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(width / WORKGROUP_SIZE), Math.ceil(height / WORKGROUP_SIZE));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return outputTexture;
  }

  #assertActive() {
    if (this.disposed) throw new Error("HierarchicalSSRPass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.uniformBuffer?.destroy();
    this.uniformBuffer = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}