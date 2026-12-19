import primaryShader from "../../shaders/path-primary-rays.wgsl?raw";

export const PATH_TRACING_RAY_STRIDE_BYTES = 32;

function requireMatrix(matrix, label) {
  const source = matrix?.elements ?? matrix;
  if ((!Array.isArray(source) && !ArrayBuffer.isView(source)) ||
      source.length !== 16 || Array.from(source).some(value => !Number.isFinite(value))) {
    throw new TypeError("Path tracing " + label + " must contain 16 finite matrix elements.");
  }
  return Array.from(source);
}

export class PathTracingPrimaryRayPass {
  constructor(device) {
    if (!device) throw new TypeError("PathTracingPrimaryRayPass requires a GPUDevice.");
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
        label: "GGE Stochastic Camera Primary Rays",
        code: primaryShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Path Tracing Primary Ray Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE Path Tracing Camera Parameters",
        size: 160,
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

  async dispatch({ camera, width, height, frameIndex = 0, rayBuffer } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    if (!camera?.isCamera || !camera.projectionMatrixInverse || !camera.matrixWorld) {
      throw new TypeError("Path tracing primary rays require an updated Three.js Camera.");
    }
    if (!Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1 ||
        width > this.device.limits.maxTextureDimension2D ||
        height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("Path tracing camera dimensions exceed the GPU 2D limits.");
    }
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 0xffffffff) {
      throw new RangeError("Path tracing frameIndex must be a uint32.");
    }
    camera.updateWorldMatrix?.(true, false);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix?.();
    const pixelCount = width * height;
    const requiredBytes = pixelCount * PATH_TRACING_RAY_STRIDE_BYTES;
    if (!rayBuffer || !Number.isSafeInteger(rayBuffer.size) || rayBuffer.size < requiredBytes ||
        requiredBytes > this.device.limits.maxStorageBufferBindingSize ||
        requiredBytes > this.device.limits.maxBufferSize) {
      throw new RangeError("Path tracing primary ray output buffer is missing or too small.");
    }
    const inverseProjection = requireMatrix(camera.projectionMatrixInverse, "inverse projection");
    const cameraWorld = requireMatrix(camera.matrixWorld, "camera world transform");
    const cameraPosition = [cameraWorld[12], cameraWorld[13], cameraWorld[14]];
    const data = new ArrayBuffer(160);
    const uints = new Uint32Array(data);
    uints.set([width, height, frameIndex, camera.isPerspectiveCamera ? 1 : 0], 0);
    new Float32Array(data, 16, 4).set([cameraPosition[0], cameraPosition[1], cameraPosition[2], 1]);
    new Float32Array(data, 32, 16).set(inverseProjection);
    new Float32Array(data, 96, 16).set(cameraWorld);
    this.device.queue.writeBuffer(this.parameterBuffer, 0, data);
    const bindGroup = this.device.createBindGroup({
      label: "GGE Path Tracing Primary Ray Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: rayBuffer } },
        { binding: 1, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Path Tracing Primary Rays" });
    const compute = encoder.beginComputePass({ label: "Jittered Camera Ray Generation" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(pixelCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return rayBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("PathTracingPrimaryRayPass has been disposed.");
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
