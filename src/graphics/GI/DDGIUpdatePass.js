import ddgiUpdateShader from "./DDGIUpdate.wgsl?raw";
import { createDDGIUpdatePlan } from "./DDGIUpdate.js";

const WORKGROUP_SIZE = 64;
const RAY_RECORD_FLOATS = 8;
const RAY_RECORD_BYTES = RAY_RECORD_FLOATS * 4;
const SH_COEFFICIENTS_PER_PROBE = 9;
const SH_RECORD_BYTES = 16;
const DISTANCE_MOMENTS_PER_PROBE = 9;
const DISTANCE_MOMENT_BYTES = 8;
const PROBE_STATE_BYTES = 32;
const PARAMETER_BYTES = 48;

export function calculateDDGIUpdateBufferLayout(probeCount, raysPerProbe) {
  if (!Number.isInteger(probeCount) || probeCount < 1) throw new RangeError("DDGI probeCount must be positive.");
  if (!Number.isInteger(raysPerProbe) || raysPerProbe < 32 || raysPerProbe > 4096) {
    throw new RangeError("DDGI raysPerProbe must be an integer in [32, 4096].");
  }
  const rayCount = probeCount * raysPerProbe;
  const layout = Object.freeze({
    rayCount,
    observationBytes: rayCount * RAY_RECORD_BYTES,
    distanceMomentBytes: probeCount * DISTANCE_MOMENTS_PER_PROBE * DISTANCE_MOMENT_BYTES,
    irradianceBytes: probeCount * SH_COEFFICIENTS_PER_PROBE * SH_RECORD_BYTES,
    probeStateBytes: probeCount * PROBE_STATE_BYTES,
    parameterBytes: PARAMETER_BYTES,
    workgroups: Math.ceil(probeCount / WORKGROUP_SIZE)
  });
  if (Object.values(layout).some((value) => !Number.isSafeInteger(value))) {
    throw new RangeError("DDGI buffer dimensions exceed safe integer precision.");
  }
  return layout;
}

function validateOptions(options) {
  const plan = createDDGIUpdatePlan(options.probeCount, options);
  const raysPerProbe = options.raysPerProbe ?? 256;
  const layout = calculateDDGIUpdateBufferLayout(plan.probeCount, raysPerProbe);
  const maxDistance = options.maxDistance ?? 100;
  const minimumValidFraction = options.minimumValidFraction ?? 0.1;
  if (!Number.isFinite(maxDistance) || maxDistance <= 0) throw new RangeError("DDGI maxDistance must be positive.");
  if (!Number.isFinite(minimumValidFraction) || minimumValidFraction < 0 || minimumValidFraction > 1) {
    throw new RangeError("DDGI minimumValidFraction must be in [0, 1].");
  }
  return Object.freeze({
    ...plan,
    raysPerProbe,
    maxDistance,
    minimumValidFraction,
    layout
  });
}

export class DDGIUpdatePass {
  constructor(device, options = {}) {
    if (!device) throw new TypeError("DDGIUpdatePass requires a GPUDevice.");
    this.device = device;
    this.options = validateOptions(options);
    this.pipeline = null;
    this.pipelinePromise = null;
    this.observationBuffer = null;
    this.shBuffers = [null, null];
    this.distanceBuffers = [null, null];
    this.stateBuffers = [null, null];
    this.parametersBuffer = null;
    this.readIndex = 0;
    this.hasUploadedObservations = false;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const { layout } = this.options;
      const storageLimit = Math.min(
        this.device.limits.maxStorageBufferBindingSize,
        this.device.limits.maxBufferSize
      );
      for (const [name, bytes] of [
        ["observations", layout.observationBytes],
        ["irradiance", layout.irradianceBytes],
        ["distance moments", layout.distanceMomentBytes],
        ["probe states", layout.probeStateBytes]
      ]) {
        if (bytes > storageLimit) throw new RangeError(`DDGI ${name} buffer exceeds GPU storage limits.`);
      }
      if (layout.workgroups > this.device.limits.maxComputeWorkgroupsPerDimension) {
        throw new RangeError("DDGI update exceeds maxComputeWorkgroupsPerDimension.");
      }

      const module = this.device.createShaderModule({
        label: "GGE Directional DDGI Update",
        code: ddgiUpdateShader
      });
      this.pipeline = await this.device.createComputePipelineAsync({
        label: "GGE DDGI Probe Update Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "updateProbe" }
      });
      this.observationBuffer = this.#createBuffer(
        "GGE DDGI Ray Observations",
        layout.observationBytes,
        GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      );
      this.shBuffers = [
        this.#createBuffer("GGE DDGI SH History A", layout.irradianceBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC),
        this.#createBuffer("GGE DDGI SH History B", layout.irradianceBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC)
      ];
      this.distanceBuffers = [
        this.#createBuffer("GGE DDGI Directional Distance A", layout.distanceMomentBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC),
        this.#createBuffer("GGE DDGI Directional Distance B", layout.distanceMomentBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC)
      ];
      this.stateBuffers = [
        this.#createBuffer("GGE DDGI Probe State A", layout.probeStateBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC),
        this.#createBuffer("GGE DDGI Probe State B", layout.probeStateBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC)
      ];
      this.parametersBuffer = this.#createBuffer(
        "GGE DDGI Update Parameters",
        layout.parameterBytes,
        GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      );
      return this;
    })();
    try {
      return await this.pipelinePromise;
    } catch (error) {
      this.pipelinePromise = null;
      this.dispose();
      throw error;
    }
  }

  async uploadObservations(observations) {
    this.#assertActive();
    await this.initialize();
    const expected = this.options.layout.rayCount * RAY_RECORD_FLOATS;
    if (!(observations instanceof Float32Array) || observations.length !== expected) {
      throw new TypeError(`DDGI observations must be Float32Array(${expected}).`);
    }
    for (let offset = 0; offset < observations.length; offset += RAY_RECORD_FLOATS) {
      const [dx, dy, dz, normalizedDistance, red, green, blue, valid] = observations.subarray(offset, offset + RAY_RECORD_FLOATS);
      if (![dx, dy, dz, normalizedDistance, red, green, blue, valid].every(Number.isFinite)) {
        throw new TypeError("DDGI observation contains non-finite values.");
      }
      if (valid !== 0 && valid !== 1) throw new RangeError("DDGI observation valid flag must be 0 or 1.");
      if (normalizedDistance < 0 || normalizedDistance > 1 || red < 0 || green < 0 || blue < 0) {
        throw new RangeError("DDGI observation distance and linear radiance must be non-negative and normalized.");
      }
      const directionLength = Math.hypot(dx, dy, dz);
      if (valid === 1 && Math.abs(directionLength - 1) > 1e-3) {
        throw new RangeError("Valid DDGI ray directions must be normalized.");
      }
    }
    this.device.queue.writeBuffer(this.observationBuffer, 0, observations);
    this.hasUploadedObservations = true;
    return this;
  }

  async update() {
    this.#assertActive();
    await this.initialize();
    if (!this.hasUploadedObservations) throw new Error("Upload scene-capture observations before updating DDGI probes.");
    const { layout, raysPerProbe } = this.options;
    const previousIndex = this.readIndex;
    const writeIndex = 1 - previousIndex;
    const params = new ArrayBuffer(PARAMETER_BYTES);
    new Uint32Array(params, 0, 4).set([
      this.options.probeCount,
      raysPerProbe,
      0,
      0
    ]);
    new Float32Array(params, 16, 8).set([
      this.options.maxDistance,
      this.options.relocationThreshold,
      this.options.maximumRelocation,
      this.options.minimumValidFraction,
      this.options.irradianceHysteresis,
      this.options.distanceHysteresis,
      0,
      0
    ]);
    this.device.queue.writeBuffer(this.parametersBuffer, 0, params);

    const bindGroup = this.device.createBindGroup({
      label: "GGE DDGI Update Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.observationBuffer } },
        { binding: 1, resource: { buffer: this.shBuffers[previousIndex] } },
        { binding: 2, resource: { buffer: this.shBuffers[writeIndex] } },
        { binding: 3, resource: { buffer: this.distanceBuffers[previousIndex] } },
        { binding: 4, resource: { buffer: this.distanceBuffers[writeIndex] } },
        { binding: 5, resource: { buffer: this.stateBuffers[previousIndex] } },
        { binding: 6, resource: { buffer: this.stateBuffers[writeIndex] } },
        { binding: 7, resource: { buffer: this.parametersBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE DDGI Temporal Probe Update" });
    const computePass = encoder.beginComputePass({ label: "Classify Relocate and Integrate Probes" });
    computePass.setPipeline(this.pipeline);
    computePass.setBindGroup(0, bindGroup);
    computePass.dispatchWorkgroups(layout.workgroups);
    computePass.end();
    this.device.queue.submit([encoder.finish()]);
    this.readIndex = writeIndex;
    return this;
  }

  async readback() {
    this.#assertActive();
    if (!this.pipeline) throw new Error("Initialize DDGI before readback.");
    const index = this.readIndex;
    const [irradiance, distanceMoments, probeStates] = await Promise.all([
      this.#readBuffer(this.shBuffers[index], this.options.layout.irradianceBytes),
      this.#readBuffer(this.distanceBuffers[index], this.options.layout.distanceMomentBytes),
      this.#readBuffer(this.stateBuffers[index], this.options.layout.probeStateBytes)
    ]);
    return Object.freeze({ irradiance, distanceMoments, probeStates });
  }

  async #readBuffer(source, size) {
    const staging = this.device.createBuffer({
      label: "GGE DDGI Readback",
      size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE DDGI Buffer Readback" });
    encoder.copyBufferToBuffer(source, 0, staging, 0, size);
    this.device.queue.submit([encoder.finish()]);
    try {
      await staging.mapAsync(GPUMapMode.READ);
      return staging.getMappedRange().slice(0);
    } finally {
      if (staging.mapState === "mapped") staging.unmap();
      staging.destroy();
    }
  }

  #createBuffer(label, size, usage) {
    const buffer = this.device.createBuffer({ label, size, usage });
    if (usage & GPUBufferUsage.STORAGE) {
      this.device.queue.writeBuffer(buffer, 0, new Uint8Array(size));
    }
    return buffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("DDGIUpdatePass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    for (const buffer of [
      this.observationBuffer,
      ...this.shBuffers,
      ...this.distanceBuffers,
      ...this.stateBuffers,
      this.parametersBuffer
    ]) buffer?.destroy();
    this.observationBuffer = null;
    this.shBuffers = [null, null];
    this.distanceBuffers = [null, null];
    this.stateBuffers = [null, null];
    this.parametersBuffer = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.hasUploadedObservations = false;
    this.disposed = true;
  }
}
