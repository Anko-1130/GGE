import injectionShader from "../../shaders/froxel-light-injection.wgsl?raw";
import { FroxelGrid, packFroxelMediumRecords, packFroxelLightRecords } from "./FroxelMath.js";

const MEDIUM_RECORD_STRIDE_BYTES = 32;
const LIGHT_RECORD_STRIDE_BYTES = 64;

function cellCountExceedsDispatch(cellCount, maximumWorkgroups) {
  return cellCount > maximumWorkgroups * 64;
}

function requireBuffer(buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes) {
    throw new RangeError(label + " GPUBuffer is missing or too small.");
  }
}

function finiteVec3(value, label, nonNegative = false) {
  if (!Array.isArray(value) || value.length !== 3 ||
      value.some((component) => !Number.isFinite(component) || (nonNegative && component < 0))) {
    throw new TypeError(label + " must be a finite " + (nonNegative ? "non-negative " : "") + "RGB/vec3 triplet.");
  }
}

export class FroxelLightingInjectionPass {
  constructor(device, grid) {
    if (!device) throw new TypeError("FroxelLightingInjectionPass requires a GPUDevice.");
    if (!(grid instanceof FroxelGrid)) throw new TypeError("FroxelLightingInjectionPass requires a FroxelGrid.");
    this.device = device;
    this.grid = grid;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.parameterBuffer = null;
    this.sourceTermsBuffer = null;
    this.disposed = false;
    const sourceBytes = grid.count * 16;
    if (!Number.isSafeInteger(sourceBytes) ||
        sourceBytes > device.limits.maxStorageBufferBindingSize ||
        sourceBytes > device.limits.maxBufferSize) {
      throw new RangeError("Froxel source-term output exceeds the active GPU storage limit.");
    }
    this.sourceTermsBuffer = device.createBuffer({
      label: "GGE Froxel Injected Source Terms",
      size: sourceBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    if (this.pipelinePromise) return this.pipelinePromise;
    this.pipelinePromise = (async () => {
      const module = this.device.createShaderModule({
        label: "GGE Froxel Direct-Light Injection",
        code: injectionShader
      });
      const pipeline = await this.device.createComputePipelineAsync({
        label: "GGE Froxel Direct-Light Injection Pipeline",
        layout: "auto",
        compute: { module, entryPoint: "main" }
      });
      this.#assertActive();
      const parameters = this.device.createBuffer({
        label: "GGE Froxel Light Injection Parameters",
        size: 64,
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
    mediumBuffer,
    lightBuffer,
    sunVisibilityBuffer,
    localVisibilityBuffer,
    lightCount,
    cameraPosition,
    sunDirection,
    sunIntensity = 1,
    sunRadiance = [1, 1, 1]
  } = {}) {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    if (!Number.isSafeInteger(lightCount) || lightCount < 0 || lightCount > 0xffffffff) {
      throw new RangeError("Froxel lightCount must be a non-negative uint32.");
    }
    if (cellCountExceedsDispatch(this.grid.count, this.device.limits.maxComputeWorkgroupsPerDimension)) {
      throw new RangeError("Froxel cell count exceeds the compute dispatch dimension limit.");
    }
    if (lightCount > Math.floor(this.device.limits.maxStorageBufferBindingSize / LIGHT_RECORD_STRIDE_BYTES)) {
      throw new RangeError("Froxel local light array exceeds the GPU storage binding limit.");
    }
    finiteVec3(cameraPosition, "Froxel camera position");
    finiteVec3(sunDirection, "Froxel sun direction");
    finiteVec3(sunRadiance, "Froxel sun radiance", true);
    if (Math.hypot(...sunDirection) <= 1e-8) throw new RangeError("Froxel sun direction cannot be zero.");
    if (!Number.isFinite(sunIntensity) || sunIntensity < 0) {
      throw new RangeError("Froxel sun intensity must be finite and non-negative.");
    }
    const cellCount = this.grid.count;
    for (const [label, bytes] of [
      ["medium", cellCount * MEDIUM_RECORD_STRIDE_BYTES],
      ["lights", Math.max(1, lightCount) * LIGHT_RECORD_STRIDE_BYTES],
      ["sun visibility", cellCount * 4],
      ["local visibility", Math.max(1, cellCount * Math.max(1, lightCount)) * 4]
    ]) {
      if (!Number.isSafeInteger(bytes) || bytes > this.device.limits.maxStorageBufferBindingSize || bytes > this.device.limits.maxBufferSize) {
        throw new RangeError("Froxel " + label + " data exceeds the active GPU storage limit.");
      }
    }
    requireBuffer(mediumBuffer, cellCount * MEDIUM_RECORD_STRIDE_BYTES, "Froxel medium");
    requireBuffer(lightBuffer, Math.max(1, lightCount) * LIGHT_RECORD_STRIDE_BYTES, "Froxel local light");
    requireBuffer(sunVisibilityBuffer, cellCount * 4, "Froxel sun visibility");
    requireBuffer(
      localVisibilityBuffer,
      Math.max(1, cellCount * Math.max(1, lightCount)) * 4,
      "Froxel local-light visibility"
    );

    const parameters = new ArrayBuffer(64);
    const uints = new Uint32Array(parameters);
    const floats = new Float32Array(parameters);
    uints.set([this.grid.columns, this.grid.rows, this.grid.depthSlices, lightCount]);
    floats.set(cameraPosition, 4);
    const sunLength = Math.hypot(...sunDirection);
    floats.set(sunDirection.map((value) => value / sunLength), 8);
    floats[11] = sunIntensity;
    floats.set(sunRadiance, 12);
    this.device.queue.writeBuffer(this.parameterBuffer, 0, parameters);

    const bindGroup = this.device.createBindGroup({
      label: "GGE Froxel Light Injection Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: mediumBuffer } },
        { binding: 1, resource: { buffer: lightBuffer } },
        { binding: 2, resource: { buffer: sunVisibilityBuffer } },
        { binding: 3, resource: { buffer: localVisibilityBuffer } },
        { binding: 4, resource: { buffer: this.sourceTermsBuffer } },
        { binding: 5, resource: { buffer: this.parameterBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Froxel Light Injection" });
    const pass = encoder.beginComputePass({ label: "Volumetric Direct-Light Scattering" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(cellCount / 64));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.sourceTermsBuffer;
  }

  #assertActive() {
    if (this.disposed) throw new Error("FroxelLightingInjectionPass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.sourceTermsBuffer?.destroy();
    this.parameterBuffer?.destroy();
    this.sourceTermsBuffer = null;
    this.parameterBuffer = null;
    this.pipeline = null;
    this.pipelinePromise = null;
    this.disposed = true;
  }
}
