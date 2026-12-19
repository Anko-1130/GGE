import sceneBVHShader from "../../shaders/scene-bvh-ray-query.wgsl?raw";

export const SCENE_BVH_NODE_STRIDE_BYTES = 48;
export const SCENE_BVH_TRIANGLE_STRIDE_BYTES = 64;
export const SCENE_BVH_ATTRIBUTE_STRIDE_BYTES = 64;
export const SCENE_BVH_INSTANCE_STRIDE_BYTES = 144;
export const SCENE_BVH_RAY_STRIDE_BYTES = 32;
export const SCENE_BVH_HIT_STRIDE_BYTES = 64;

function requireBuffer(buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes) {
    throw new RangeError("Scene BVH " + label + " GPUBuffer is missing or too small.");
  }
}

export class SceneBVHRayQueryPass {
  constructor(device) {
    if (!device) throw new TypeError("SceneBVHRayQueryPass requires a GPUDevice.");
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
        label: "GGE Scene TLAS and Instanced BLAS Traversal",
        code: sceneBVHShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Scene BVH Ray Query Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      const parameters = this.device.createBuffer({
        label: "GGE Scene BVH Parameters",
        size: 32,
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

  async dispatch({
    tlasNodeBuffer,
    blasNodeBuffer,
    triangleBuffer,
    attributeBuffer,
    instanceBuffer,
    instanceIndexBuffer,
    rayBuffer,
    hitBuffer,
    tlasNodeCount,
    blasNodeCount,
    triangleCount,
    instanceCount,
    instanceIndexCount,
    rayCount
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    const counts = [
      ["tlasNodeCount", tlasNodeCount],
      ["blasNodeCount", blasNodeCount],
      ["triangleCount", triangleCount],
      ["instanceCount", instanceCount],
      ["instanceIndexCount", instanceIndexCount],
      ["rayCount", rayCount]
    ];
    for (const [label, value] of counts) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
        throw new RangeError("Scene BVH " + label + " must be a positive uint32.");
      }
    }
    if (instanceIndexCount > instanceCount) {
      throw new RangeError("Scene BVH instance index count cannot exceed the instance count.");
    }
    const sizes = [
      ["TLAS node", tlasNodeBuffer, tlasNodeCount * SCENE_BVH_NODE_STRIDE_BYTES],
      ["BLAS node", blasNodeBuffer, blasNodeCount * SCENE_BVH_NODE_STRIDE_BYTES],
      ["triangle", triangleBuffer, triangleCount * SCENE_BVH_TRIANGLE_STRIDE_BYTES],
      ["triangle attribute", attributeBuffer, triangleCount * SCENE_BVH_ATTRIBUTE_STRIDE_BYTES],
      ["instance", instanceBuffer, instanceCount * SCENE_BVH_INSTANCE_STRIDE_BYTES],
      ["instance index", instanceIndexBuffer, instanceIndexCount * 4],
      ["ray", rayBuffer, rayCount * SCENE_BVH_RAY_STRIDE_BYTES],
      ["hit", hitBuffer, rayCount * SCENE_BVH_HIT_STRIDE_BYTES]
    ];
    for (const [label, buffer, bytes] of sizes) {
      if (!Number.isSafeInteger(bytes) ||
          bytes > this.device.limits.maxStorageBufferBindingSize ||
          bytes > this.device.limits.maxBufferSize) {
        throw new RangeError("Scene BVH " + label + " buffer exceeds the active GPU limit.");
      }
      requireBuffer(buffer, bytes, label);
    }
    if (rayCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("Scene BVH ray count exceeds the compute dispatch limit.");
    }
    this.device.queue.writeBuffer(this.parameterBuffer, 0, new Uint32Array([
      rayCount, tlasNodeCount, blasNodeCount, triangleCount,
      instanceCount, instanceIndexCount, 64, 0
    ]));
    const bindGroup = this.device.createBindGroup({
      label: "GGE Scene BVH Ray Query Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: tlasNodeBuffer } },
        { binding: 1, resource: { buffer: blasNodeBuffer } },
        { binding: 2, resource: { buffer: triangleBuffer } },
        { binding: 3, resource: { buffer: attributeBuffer } },
        { binding: 4, resource: { buffer: instanceBuffer } },
        { binding: 5, resource: { buffer: instanceIndexBuffer } },
        { binding: 6, resource: { buffer: rayBuffer } },
        { binding: 7, resource: { buffer: hitBuffer } },
        { binding: 8, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Scene BVH Ray Query" });
    const compute = encoder.beginComputePass({ label: "TLAS Instance and BLAS Traversal" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(rayCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return hitBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("SceneBVHRayQueryPass has been disposed.");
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
