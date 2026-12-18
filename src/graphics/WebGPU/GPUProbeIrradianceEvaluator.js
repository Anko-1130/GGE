import irradianceShader from "../../shaders/sh-irradiance.wgsl?raw";

const WORKGROUP_SIZE = 64;
const SH_COEFFICIENT_COUNT = 27;

function nextPowerOfTwo(value) {
  return value <= 1 ? 1 : 2 ** Math.ceil(Math.log2(value));
}

export class GPUProbeIrradianceEvaluator {
  constructor(device) {
    if (!device) throw new TypeError("GPUProbeIrradianceEvaluator requires a GPUDevice.");
    this.device = device;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.coefficientBuffer = null;
    this.normalBuffer = null;
    this.outputBuffer = null;
    this.configBuffer = null;
    this.bindGroup = null;
    this.normalCapacity = 0;
    this.activeNormalCount = 0;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({
        label: "GGE SH9 Diffuse Irradiance",
        code: irradianceShader
      });
      this.pipeline = await this.device.createComputePipelineAsync({
        label: "GGE SH9 Irradiance Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.coefficientBuffer = this.device.createBuffer({
        label: "GGE SH9 Coefficients",
        size: SH_COEFFICIENT_COUNT * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      });
      this.configBuffer = this.device.createBuffer({
        label: "GGE SH9 Evaluation Parameters",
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

  async evaluate(coefficients, normals) {
    this.#assertActive();
    await this.initialize();
    if (!(coefficients instanceof Float32Array) || coefficients.length !== SH_COEFFICIENT_COUNT) {
      throw new TypeError("SH9 requires exactly 27 float32 RGB coefficients.");
    }
    if (!coefficients.every(Number.isFinite)) throw new TypeError("SH9 coefficients must be finite.");
    if (!(normals instanceof Float32Array) || normals.length === 0 || normals.length % 4 !== 0) {
      throw new TypeError("Normals must be non-empty Float32Array vec4 records.");
    }
    if (!normals.every(Number.isFinite)) throw new TypeError("Normal input contains non-finite values.");
    const count = normals.length / 4;
    for (let index = 0; index < count; index += 1) {
      const offset = index * 4;
      if (Math.hypot(normals[offset], normals[offset + 1], normals[offset + 2]) <= 1e-12) {
        throw new RangeError(`Normal ${index} has zero length.`);
      }
    }
    if (Math.ceil(count / WORKGROUP_SIZE) > this.device.limits.maxComputeWorkgroupsPerDimension) {
      throw new RangeError("SH9 evaluation exceeds maxComputeWorkgroupsPerDimension.");
    }
    const normalBytes = nextPowerOfTwo(count) * 16;
    const outputBytes = normalBytes;
    const limit = Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize);
    if (normalBytes > limit || outputBytes > limit) throw new RangeError("SH9 buffers exceed GPU storage limits.");

    this.#ensureNormalCapacity(count);
    this.activeNormalCount = count;
    this.device.queue.writeBuffer(this.coefficientBuffer, 0, coefficients);
    this.device.queue.writeBuffer(this.normalBuffer, 0, normals);
    this.device.queue.writeBuffer(this.configBuffer, 0, new Uint32Array([count, 0, 0, 0]));

    const encoder = this.device.createCommandEncoder({ label: "GGE SH9 Irradiance Evaluation" });
    const pass = encoder.beginComputePass({ label: "Evaluate Diffuse Probe Irradiance" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(Math.ceil(count / WORKGROUP_SIZE));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.outputBuffer;
  }

  #ensureNormalCapacity(count) {
    if (count <= this.normalCapacity && this.bindGroup) return;
    this.normalBuffer?.destroy();
    this.outputBuffer?.destroy();
    this.normalCapacity = nextPowerOfTwo(count);
    const byteLength = this.normalCapacity * 16;
    this.normalBuffer = this.device.createBuffer({
      label: "GGE SH9 World Normals",
      size: byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    this.outputBuffer = this.device.createBuffer({
      label: "GGE SH9 Diffuse Irradiance Output",
      size: byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });
    this.bindGroup = this.device.createBindGroup({
      label: "GGE SH9 Evaluation Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.normalBuffer } },
        { binding: 1, resource: { buffer: this.coefficientBuffer } },
        { binding: 2, resource: { buffer: this.outputBuffer } },
        { binding: 3, resource: { buffer: this.configBuffer } }
      ]
    });
  }

  async readback(count = this.activeNormalCount) {
    this.#assertActive();
    if (!this.outputBuffer || !Number.isInteger(count) || count < 0 || count > this.activeNormalCount) {
      throw new RangeError("SH9 readback count exceeds the last evaluation.");
    }
    if (count === 0) return new Float32Array();
    const byteLength = count * 16;
    const staging = this.device.createBuffer({
      label: "GGE SH9 Irradiance Readback",
      size: byteLength,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE SH9 Readback" });
    encoder.copyBufferToBuffer(this.outputBuffer, 0, staging, 0, byteLength);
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
    if (this.disposed) throw new Error("GPUProbeIrradianceEvaluator has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    for (const buffer of [this.coefficientBuffer, this.normalBuffer, this.outputBuffer, this.configBuffer]) buffer?.destroy();
    this.coefficientBuffer = null;
    this.normalBuffer = null;
    this.outputBuffer = null;
    this.configBuffer = null;
    this.bindGroup = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.normalCapacity = 0;
    this.activeNormalCount = 0;
    this.disposed = true;
  }
}