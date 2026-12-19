import candidateEvaluateShader from "../../shaders/restir-path-candidate-evaluate.wgsl?raw";
import { RESTIR_PATH_RAY_STRIDE_BYTES } from "./RestirPathCandidateRayPass.js";
import { RESTIR_PATH_CANDIDATE_STRIDE_BYTES } from "./RestirPathReservoirSelectPass.js";
import { SCENE_BVH_HIT_STRIDE_BYTES } from "./SceneBVHRayQueryPass.js";
import { RESTIR_SURFACE_STRIDE_BYTES } from "./RestirCandidateLayout.js";

function requireBuffer(device, buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes ||
      bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
    throw new RangeError("ReSTIR path candidate " + label + " GPUBuffer is missing or too small.");
  }
}

export class RestirPathCandidateEvalPass {
  constructor(device) {
    if (!device) throw new TypeError("RestirPathCandidateEvalPass requires a GPUDevice.");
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
        label: "GGE ReSTIR Path Candidate Evaluation",
        code: candidateEvaluateShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE ReSTIR Path Candidate Evaluation Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      this.pipeline = pipeline;
      this.parameterBuffer = this.device.createBuffer({
        label: "GGE ReSTIR Path Candidate Eval Parameters",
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
    surfaceBuffer,
    rayBuffer,
    hitBuffer,
    pathRadianceBuffer,
    candidateBuffer,
    pixelCount,
    candidatesPerPixel
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    for (const [label, value] of [["pixelCount", pixelCount], ["candidatesPerPixel", candidatesPerPixel]]) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
        throw new RangeError("ReSTIR path eval " + label + " must be a positive uint32.");
      }
    }
    const candidateCount = pixelCount * candidatesPerPixel;
    requireBuffer(this.device, surfaceBuffer, pixelCount * RESTIR_SURFACE_STRIDE_BYTES, "surface");
    requireBuffer(this.device, rayBuffer, candidateCount * RESTIR_PATH_RAY_STRIDE_BYTES, "ray");
    requireBuffer(this.device, hitBuffer, candidateCount * SCENE_BVH_HIT_STRIDE_BYTES, "hit");
    requireBuffer(this.device, pathRadianceBuffer, candidateCount * 16, "path radiance");
    requireBuffer(this.device, candidateBuffer, candidateCount * RESTIR_PATH_CANDIDATE_STRIDE_BYTES, "payload");
    if (candidateCount > this.device.limits.maxComputeWorkgroupsPerDimension * 64) {
      throw new RangeError("ReSTIR path candidate count exceeds the compute dispatch limit.");
    }
    this.device.queue.writeBuffer(this.parameterBuffer, 0, new Uint32Array([
      pixelCount, candidatesPerPixel, 0, 0
    ]));
    const bindGroup = this.device.createBindGroup({
      label: "GGE ReSTIR Path Candidate Eval Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: surfaceBuffer } },
        { binding: 1, resource: { buffer: rayBuffer } },
        { binding: 2, resource: { buffer: hitBuffer } },
        { binding: 3, resource: { buffer: pathRadianceBuffer } },
        { binding: 4, resource: { buffer: candidateBuffer } },
        { binding: 5, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ReSTIR Path Candidate Evaluation" });
    const compute = encoder.beginComputePass({ label: "Secondary Path Radiance and Geometry Evaluation" });
    compute.setPipeline(this.pipeline);
    compute.setBindGroup(0, bindGroup);
    compute.dispatchWorkgroups(Math.ceil(candidateCount / 64));
    compute.end();
    this.device.queue.submit([encoder.finish()]);
    return candidateBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirPathCandidateEvalPass has been disposed.");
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
