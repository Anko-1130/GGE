import sdfShader from "../../shaders/sdf-ray-march.wgsl?raw";

export const SDF_PRIMITIVE_STRIDE_BYTES = 64;
export const SDF_NODE_STRIDE_BYTES = 48;
export const SDF_RAY_STRIDE_BYTES = 32;
export const SDF_HIT_STRIDE_BYTES = 32;

function requireBuffer(buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes) {
    throw new RangeError(label + " GPUBuffer is missing or too small.");
  }
}

export class SDFRayMarchPass {
  constructor(device) {
    if (!device) throw new TypeError("SDFRayMarchPass requires a GPUDevice.");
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
        label: "GGE Signed Distance Field Ray Marching",
        code: sdfShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE SDF Ray March Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE SDF Ray March Parameters",
        size: 32,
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
    primitiveBuffer,
    hierarchyBuffer,
    rayBuffer,
    hitBuffer,
    primitiveCount,
    nodeCount,
    rayCount,
    maxSteps = 256,
    epsilon = 0.001,
    stepScale = 0.8,
    minStep = 0.0001
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    if (!Number.isSafeInteger(primitiveCount) || primitiveCount < 1 || primitiveCount > 0xffffffff) {
      throw new RangeError("SDF primitiveCount must be a positive uint32.");
    }
    if (!Number.isSafeInteger(nodeCount) || nodeCount < 1 || nodeCount > 0xffffffff) {
      throw new RangeError("SDF nodeCount must be a positive uint32.");
    }
    if (!Number.isSafeInteger(rayCount) || rayCount < 1 || rayCount > 0xffffffff) {
      throw new RangeError("SDF rayCount must be a positive uint32.");
    }
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 4096) {
      throw new RangeError("SDF maxSteps must be an integer in [1, 4096].");
    }
    if (!Number.isFinite(epsilon) || epsilon <= 0 ||
        !Number.isFinite(stepScale) || stepScale <= 0 || stepScale > 1 ||
        !Number.isFinite(minStep) || minStep <= 0 || minStep > epsilon) {
      throw new RangeError("Invalid SDF ray-march convergence settings.");
    }
    const sizes = [
      ["primitive", primitiveBuffer, primitiveCount * SDF_PRIMITIVE_STRIDE_BYTES],
      ["hierarchy", hierarchyBuffer, nodeCount * SDF_NODE_STRIDE_BYTES],
      ["ray", rayBuffer, rayCount * SDF_RAY_STRIDE_BYTES],
      ["hit", hitBuffer, rayCount * SDF_HIT_STRIDE_BYTES]
    ];
    for (const [label, buffer, bytes] of sizes) {
      if (!Number.isSafeInteger(bytes) ||
          bytes > this.device.limits.maxStorageBufferBindingSize ||
          bytes > this.device.limits.maxBufferSize) {
        throw new RangeError("SDF " + label + " buffer exceeds the active GPU limit.");
      }
      requireBuffer(buffer, bytes, label);
    }
    if (rayCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("SDF ray count exceeds the compute dispatch limit.");
    }

    const parameterBytes = new ArrayBuffer(32);
    const uints = new Uint32Array(parameterBytes);
    const floats = new Float32Array(parameterBytes);
    uints.set([rayCount, primitiveCount, nodeCount, maxSteps]);
    floats[4] = epsilon;
    floats[5] = stepScale;
    floats[6] = minStep;
    this.device.queue.writeBuffer(this.parameterBuffer, 0, parameterBytes);
    const bindGroup = this.device.createBindGroup({
      label: "GGE SDF Ray March Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: primitiveBuffer } },
        { binding: 1, resource: { buffer: hierarchyBuffer } },
        { binding: 2, resource: { buffer: rayBuffer } },
        { binding: 3, resource: { buffer: hitBuffer } },
        { binding: 4, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE SDF Ray March" });
    const pass = encoder.beginComputePass({ label: "GGE SDF Sphere Tracing" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(rayCount / 64));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return hitBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("SDFRayMarchPass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.parameterBuffer?.destroy();
    this.parameterBuffer = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}
