import pathTracingShader from "../../shaders/path-tracing.wgsl?raw";
import {
  SCENE_BVH_NODE_STRIDE_BYTES,
  SCENE_BVH_TRIANGLE_STRIDE_BYTES,
  SCENE_BVH_ATTRIBUTE_STRIDE_BYTES,
  SCENE_BVH_INSTANCE_STRIDE_BYTES,
  SCENE_BVH_RAY_STRIDE_BYTES
} from "./SceneBVHRayQueryPass.js";
import { PATH_MATERIAL_STRIDE_BYTES } from "./PathTracingMaterialLayout.js";

function requireBuffer(device, buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes) {
    throw new RangeError("Path tracing " + label + " GPUBuffer is missing or too small.");
  }
  if (!Number.isSafeInteger(bytes) || bytes > device.limits.maxStorageBufferBindingSize ||
      bytes > device.limits.maxBufferSize) {
    throw new RangeError("Path tracing " + label + " buffer exceeds the active WebGPU limits.");
  }
}

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
    throw new RangeError("Path tracing " + label + " must be a positive uint32.");
  }
}

export class PathTracingPass {
  constructor(device, {
    maxBounces = 6,
    maxSSSSteps = 32,
    environmentRadiance = [0, 0, 0]
  } = {}) {
    if (!device) throw new TypeError("PathTracingPass requires a GPUDevice.");
    if (!Number.isSafeInteger(maxBounces) || maxBounces < 1 || maxBounces > 32) {
      throw new RangeError("Path tracing maxBounces must be an integer in [1, 32].");
    }
    if (!Number.isSafeInteger(maxSSSSteps) || maxSSSSteps < 1 || maxSSSSteps > 128) {
      throw new RangeError("Path tracing maxSSSSteps must be an integer in [1, 128].");
    }
    this.device = device;
    this.maxBounces = maxBounces;
    this.maxSSSSteps = maxSSSSteps;
    this.environmentRadiance = this.#validateRadiance(environmentRadiance);
    this.pipeline = null;
    this.pipelinePromise = null;
    this.parameterBuffer = null;
    this.emptyLightBuffer = null;
    this.fallbackMaterialTexture = null;
    this.fallbackMaterialSampler = null;
    this.disposed = false;
  }

  #validateRadiance(value) {
    if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== 3 ||
        Array.from(value).some(component => !Number.isFinite(component) || component < 0 || component > 1e12)) {
      throw new TypeError("Path tracing environmentRadiance must be a finite non-negative RGB triplet.");
    }
    return Object.freeze(Array.from(value));
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({
        label: "GGE BVH Monte Carlo Path Tracing and Random Walk BSSRDF",
        code: pathTracingShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Physical Path Tracing Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      const parameters = this.device.createBuffer({
        label: "GGE Path Tracing Parameters",
        size: 64,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      });
      const fallbackTexture = this.device.createTexture({
        label: "GGE White Fallback Material Texture Array",
        size: { width: 1, height: 1, depthOrArrayLayers: 1 },
        format: "rgba8unorm",
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
      });
      this.device.queue.writeTexture(
        { texture: fallbackTexture }, new Uint8Array([255, 255, 255, 255]),
        { bytesPerRow: 4, rowsPerImage: 1 }, { width: 1, height: 1, depthOrArrayLayers: 1 }
      );
      const fallbackSampler = this.device.createSampler({
        label: "GGE Fallback Material Sampler",
        addressModeU: "repeat", addressModeV: "repeat",
        magFilter: "linear", minFilter: "linear", mipmapFilter: "linear"
      });
      this.pipeline = pipeline;
      this.parameterBuffer = parameters;
      this.fallbackMaterialTexture = fallbackTexture;
      this.fallbackMaterialSampler = fallbackSampler;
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
    sceneBVH,
    materialBuffer,
    materialTextureArray = null,
    lightBuffer,
    rayBuffer,
    radianceBuffer,
    rayCount,
    materialCount,
    lightCount = 0,
    frameIndex = 0,
    environmentRadiance = this.environmentRadiance
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    positiveInteger(rayCount, "rayCount");
    positiveInteger(materialCount, "materialCount");
    if (!Number.isSafeInteger(lightCount) || lightCount < 0 || lightCount > 0xffffffff) {
      throw new RangeError("Path tracing lightCount must be a uint32.");
    }
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 0xffffffff) {
      throw new RangeError("Path tracing frameIndex must be a uint32.");
    }
    const environment = this.#validateRadiance(environmentRadiance);
    if (lightCount === 0) {
      if (!this.emptyLightBuffer) {
        this.emptyLightBuffer = this.device.createBuffer({
          label: "GGE Empty Path Tracing Light Table",
          size: 64,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
        });
        this.device.queue.writeBuffer(this.emptyLightBuffer, 0, new Uint32Array(16));
      }
      lightBuffer = this.emptyLightBuffer;
    }
    if (!sceneBVH || typeof sceneBVH !== "object") {
      throw new TypeError("Path tracing requires a packed scene TLAS/BLAS buffer set.");
    }
    for (const key of ["tlasNodeCount", "blasNodeCount", "triangleCount", "instanceCount", "instanceIndexCount"]) {
      positiveInteger(sceneBVH[key], key);
    }
    const sizes = [
      ["TLAS nodes", sceneBVH.tlasNodeBuffer, sceneBVH.tlasNodeCount * SCENE_BVH_NODE_STRIDE_BYTES],
      ["BLAS nodes", sceneBVH.blasNodeBuffer, sceneBVH.blasNodeCount * SCENE_BVH_NODE_STRIDE_BYTES],
      ["triangles", sceneBVH.triangleBuffer, sceneBVH.triangleCount * SCENE_BVH_TRIANGLE_STRIDE_BYTES],
      ["triangle attributes", sceneBVH.attributeBuffer, sceneBVH.triangleCount * SCENE_BVH_ATTRIBUTE_STRIDE_BYTES],
      ["instances", sceneBVH.instanceBuffer, sceneBVH.instanceCount * SCENE_BVH_INSTANCE_STRIDE_BYTES],
      ["instance indices", sceneBVH.instanceIndexBuffer, sceneBVH.instanceIndexCount * 4],
      ["materials", materialBuffer, materialCount * PATH_MATERIAL_STRIDE_BYTES],
      ["lights", lightBuffer, Math.max(1, lightCount) * 64],
      ["primary rays", rayBuffer, rayCount * SCENE_BVH_RAY_STRIDE_BYTES],
      ["radiance output", radianceBuffer, rayCount * 16]
    ];
    for (const [label, buffer, bytes] of sizes) {
      requireBuffer(this.device, buffer, bytes, label);
    }
    if (rayCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("Path tracing rayCount exceeds the compute dispatch limit.");
    }

    const data = new ArrayBuffer(64);
    const uints = new Uint32Array(data);
    uints.set([
      rayCount, sceneBVH.tlasNodeCount, sceneBVH.blasNodeCount, sceneBVH.triangleCount,
      sceneBVH.instanceCount, sceneBVH.instanceIndexCount, materialCount, lightCount,
      this.maxBounces, this.maxSSSSteps, frameIndex, 64
    ]);
    new Float32Array(data, 48, 4).set([...environment, 0]);
    this.device.queue.writeBuffer(this.parameterBuffer, 0, data);

    const bindGroup = this.device.createBindGroup({
      label: "GGE Path Tracing Scene and Material Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: sceneBVH.tlasNodeBuffer } },
        { binding: 1, resource: { buffer: sceneBVH.blasNodeBuffer } },
        { binding: 2, resource: { buffer: sceneBVH.triangleBuffer } },
        { binding: 3, resource: { buffer: sceneBVH.attributeBuffer } },
        { binding: 4, resource: { buffer: sceneBVH.instanceBuffer } },
        { binding: 5, resource: { buffer: sceneBVH.instanceIndexBuffer } },
        { binding: 6, resource: { buffer: materialBuffer } },
        { binding: 7, resource: { buffer: lightBuffer } },
        { binding: 8, resource: { buffer: rayBuffer } },
        { binding: 9, resource: { buffer: radianceBuffer } },
        { binding: 10, resource: { buffer: this.parameterBuffer } },
        { binding: 11, resource: (materialTextureArray?.texture ?? this.fallbackMaterialTexture).createView({ dimension: "2d-array" }) },
        { binding: 12, resource: materialTextureArray?.sampler ?? this.fallbackMaterialSampler }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Physical Path Tracing" });
    const compute = encoder.beginComputePass({ label: "Scene BVH Path Tracing with Volumetric SSS" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(rayCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return radianceBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("PathTracingPass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.parameterBuffer?.destroy();
    this.parameterBuffer = null;
    this.emptyLightBuffer?.destroy();
    this.emptyLightBuffer = null;
    this.fallbackMaterialTexture?.destroy();
    this.fallbackMaterialTexture = null;
    this.fallbackMaterialSampler = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.device = null;
    this.disposed = true;
  }
}
