import deformationShader from "../../shaders/vegetation-wind.wgsl?raw";

const WORKGROUP_SIZE = 64;

export class GPUVegetationDeformer {
  constructor(device) {
    if (!device) throw new TypeError("GPUVegetationDeformer requires a GPUDevice.");
    this.device = device;
    this.pipeline = null;
    this.bindGroup = null;
    this.restBuffer = null;
    this.deformedBuffer = null;
    this.uniformBuffer = null;
    this.vertexCount = 0;
    this.disposed = false;
  }

  async initialize(restPositions) {
    this.#assertActive();
    if (this.pipeline) throw new Error("GPUVegetationDeformer is already initialized.");
    if (!(restPositions instanceof Float32Array) || restPositions.length === 0 || restPositions.length % 4 !== 0) {
      throw new TypeError("Rest positions must be a non-empty Float32Array of vec4 records.");
    }
    const byteLength = restPositions.byteLength;
    const limit = Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize);
    if (byteLength > limit) throw new RangeError("Vegetation vertex buffer exceeds the active GPU storage limit.");

    const module = this.device.createShaderModule({ label: "GGE Vegetation Wind Deformation", code: deformationShader });
    this.pipeline = await this.device.createComputePipelineAsync({
      label: "GGE Vegetation Wind Compute",
      layout: "auto",
      compute: { module, entryPoint: "main" }
    });

    this.vertexCount = restPositions.length / 4;
    this.restBuffer = this.device.createBuffer({
      label: "GGE Vegetation Rest Positions",
      size: byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    this.deformedBuffer = this.device.createBuffer({
      label: "GGE Vegetation Deformed Positions",
      size: byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_SRC
    });
    this.uniformBuffer = this.device.createBuffer({
      label: "GGE Vegetation Wind Uniforms",
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.device.queue.writeBuffer(this.restBuffer, 0, restPositions);
    this.bindGroup = this.device.createBindGroup({
      label: "GGE Vegetation Deformation Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.restBuffer } },
        { binding: 1, resource: { buffer: this.deformedBuffer } },
        { binding: 2, resource: { buffer: this.uniformBuffer } }
      ]
    });
    return this;
  }

  update(timeSeconds, windField) {
    this.#assertActive();
    if (!this.pipeline || !this.bindGroup) throw new Error("Initialize the deformer before updating it.");
    if (!Number.isFinite(timeSeconds)) throw new TypeError("Wind time must be finite.");
    if (typeof windField?.toUniformArray !== "function") throw new TypeError("A compatible WindField is required.");
    const uniforms = windField.toUniformArray(timeSeconds);
    if (!(uniforms instanceof Float32Array) || uniforms.byteLength !== 32) {
      throw new TypeError("WindField uniforms must contain eight float32 values.");
    }
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniforms);
    const encoder = this.device.createCommandEncoder({ label: "GGE Vegetation Deformation" });
    const pass = encoder.beginComputePass({ label: "Wind Bend Compute" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(Math.ceil(this.vertexCount / WORKGROUP_SIZE));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.deformedBuffer;
  }

  async readback() {
    this.#assertActive();
    if (!this.deformedBuffer) throw new Error("Initialize and update the deformer before readback.");
    const byteLength = this.vertexCount * 16;
    const staging = this.device.createBuffer({
      label: "GGE Vegetation Readback",
      size: byteLength,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.deformedBuffer, 0, staging, 0, byteLength);
    this.device.queue.submit([encoder.finish()]);
    try {
      await staging.mapAsync(GPUMapMode.READ);
      return new Float32Array(staging.getMappedRange().slice(0));
    } finally {
      if (staging.mapState === "mapped") staging.unmap();
      staging.destroy();
    }
  }

  #assertActive() {
    if (this.disposed) throw new Error("GPUVegetationDeformer has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.restBuffer?.destroy();
    this.deformedBuffer?.destroy();
    this.uniformBuffer?.destroy();
    this.restBuffer = null;
    this.deformedBuffer = null;
    this.uniformBuffer = null;
    this.bindGroup = null;
    this.pipeline = null;
    this.vertexCount = 0;
    this.disposed = true;
  }
}