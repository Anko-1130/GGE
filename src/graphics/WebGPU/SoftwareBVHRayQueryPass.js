import bvhShader from "../../shaders/bvh-ray-query.wgsl?raw";

export const BVH_NODE_STRIDE_BYTES = 48;
export const BVH_TRIANGLE_STRIDE_BYTES = 64;
export const BVH_RAY_STRIDE_BYTES = 32;
export const BVH_HIT_STRIDE_BYTES = 32;

function requireBuffer(buffer, size, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < size) {
    throw new RangeError(label + " GPUBuffer is missing or too small.");
  }
}

export class SoftwareBVHRayQueryPass {
  constructor(device) {
    if (!device) throw new TypeError("SoftwareBVHRayQueryPass requires a GPUDevice.");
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
        label: "GGE Software BVH Ray Traversal",
        code: bvhShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Software BVH Ray Query Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE Software BVH Ray Query Parameters",
        size: 16,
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
    nodeBuffer,
    triangleBuffer,
    rayBuffer,
    hitBuffer,
    nodeCount,
    triangleCount,
    rayCount
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    for (const [label, value] of [
      ["nodeCount", nodeCount],
      ["triangleCount", triangleCount],
      ["rayCount", rayCount]
    ]) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
        throw new RangeError("BVH " + label + " must be a positive uint32.");
      }
    }
    const sizes = [
      ["node", nodeBuffer, nodeCount * BVH_NODE_STRIDE_BYTES],
      ["triangle", triangleBuffer, triangleCount * BVH_TRIANGLE_STRIDE_BYTES],
      ["ray", rayBuffer, rayCount * BVH_RAY_STRIDE_BYTES],
      ["hit", hitBuffer, rayCount * BVH_HIT_STRIDE_BYTES]
    ];
    for (const [label, buffer, bytes] of sizes) {
      if (!Number.isSafeInteger(bytes) ||
          bytes > this.device.limits.maxStorageBufferBindingSize ||
          bytes > this.device.limits.maxBufferSize) {
        throw new RangeError("BVH " + label + " buffer exceeds the active GPU limit.");
      }
      requireBuffer(buffer, bytes, label);
    }
    if (rayCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("BVH ray count exceeds the compute dispatch limit.");
    }

    this.device.queue.writeBuffer(
      this.parameterBuffer,
      0,
      new Uint32Array([rayCount, nodeCount, triangleCount, 64])
    );
    const bindGroup = this.device.createBindGroup({
      label: "GGE Software BVH Ray Query Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: nodeBuffer } },
        { binding: 1, resource: { buffer: triangleBuffer } },
        { binding: 2, resource: { buffer: rayBuffer } },
        { binding: 3, resource: { buffer: hitBuffer } },
        { binding: 4, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Software BVH Ray Query" });
    const pass = encoder.beginComputePass({ label: "Triangle BVH Ray Traversal" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(rayCount / 64));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return hitBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("SoftwareBVHRayQueryPass has been disposed.");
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
