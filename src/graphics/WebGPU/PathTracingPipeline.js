import { PathTracingPrimaryRayPass } from "./PathTracingPrimaryRayPass.js";
import { PathTracingPass } from "./PathTracingPass.js";
import { PathTracingAccumulatePass } from "./PathTracingAccumulatePass.js";
import { PATH_TRACING_RAY_STRIDE_BYTES } from "./PathTracingPrimaryRayPass.js";

const BUFFER_USAGE = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
const RADIANCE_STRIDE_BYTES = 16;

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
    throw new RangeError("PathTracingPipeline " + label + " must be a positive uint32.");
  }
}

export class PathTracingPipeline {
  constructor(device, {
    maxBounces = 6,
    maxSSSSteps = 32,
    maxAccumulatedSamples = 65535,
    environmentRadiance = [0, 0, 0]
  } = {}) {
    if (!device) throw new TypeError("PathTracingPipeline requires a GPUDevice.");
    if (!Number.isSafeInteger(maxAccumulatedSamples) || maxAccumulatedSamples < 1 ||
        maxAccumulatedSamples > 0xffffffff) {
      throw new RangeError("PathTracingPipeline maxAccumulatedSamples must be a positive uint32.");
    }
    this.device = device;
    this.primaryPass = new PathTracingPrimaryRayPass(device);
    this.pathPass = new PathTracingPass(device, { maxBounces, maxSSSSteps, environmentRadiance });
    this.accumulatePass = new PathTracingAccumulatePass(device);
    this.maxAccumulatedSamples = maxAccumulatedSamples;
    this.resources = null;
    this.width = 0;
    this.height = 0;
    this.sampleCount = 0;
    this.disposed = false;
  }

  #assertActive() {
    if (this.disposed) throw new Error("PathTracingPipeline has been disposed.");
  }

  #releaseResources() {
    if (!this.resources) return;
    this.resources.rayBuffer.destroy();
    this.resources.sampleRadianceBuffer.destroy();
    this.resources.previousRadianceBuffer.destroy();
    this.resources.nextRadianceBuffer.destroy();
    this.resources.radianceTexture.destroy();
    this.resources = null;
    this.width = 0;
    this.height = 0;
    this.sampleCount = 0;
  }

  #createBuffer(label, size) {
    if (!Number.isSafeInteger(size) || size < 4 ||
        size > this.device.limits.maxStorageBufferBindingSize ||
        size > this.device.limits.maxBufferSize) {
      throw new RangeError("PathTracingPipeline " + label + " exceeds the active GPU storage limits.");
    }
    return this.device.createBuffer({
      label: "GGE Path Tracing " + label,
      size: Math.ceil(size / 4) * 4,
      usage: BUFFER_USAGE
    });
  }

  #ensureResources(width, height) {
    if (this.resources && width === this.width && height === this.height) return;
    this.#releaseResources();
    const pixels = width * height;
    positiveInteger(pixels, "pixel count");
    const bytes = pixels * RADIANCE_STRIDE_BYTES;
    const rayBytes = pixels * PATH_TRACING_RAY_STRIDE_BYTES;
    const resources = {};
    try {
      resources.rayBuffer = this.#createBuffer("Primary Rays", rayBytes);
      resources.sampleRadianceBuffer = this.#createBuffer("Per-Sample Radiance", bytes);
      resources.previousRadianceBuffer = this.#createBuffer("Accumulation History A", bytes);
      resources.nextRadianceBuffer = this.#createBuffer("Accumulation History B", bytes);
      resources.radianceTexture = this.device.createTexture({
        label: "GGE Progressive Linear HDR Path Tracing Output",
        size: { width, height, depthOrArrayLayers: 1 },
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
      });
    } catch (error) {
      for (const buffer of [
        resources.rayBuffer,
        resources.sampleRadianceBuffer,
        resources.previousRadianceBuffer,
        resources.nextRadianceBuffer
      ]) buffer?.destroy();
      resources.radianceTexture?.destroy();
      throw error;
    }
    this.resources = resources;
    this.width = width;
    this.height = height;
    this.sampleCount = 0;
  }

  resetAccumulation() {
    this.#assertActive();
    this.sampleCount = 0;
    if (!this.resources) return;
    const encoder = this.device.createCommandEncoder({ label: "GGE Reset Path Tracing Accumulation" });
    encoder.clearBuffer(this.resources.previousRadianceBuffer);
    encoder.clearBuffer(this.resources.nextRadianceBuffer);
    this.device.queue.submit([encoder.finish()]);
  }

  async render({
    camera,
    width,
    height,
    sceneBVH,
    materialBuffer,
    materialTextureArray = null,
    materialCount,
    lightBuffer,
    lightCount = 0,
    environmentRadiance,
    frameIndex = this.sampleCount
  } = {}) {
    this.#assertActive();
    positiveInteger(width, "width");
    positiveInteger(height, "height");
    if (width > this.device.limits.maxTextureDimension2D ||
        height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("PathTracingPipeline dimensions exceed the GPU 2D limits.");
    }
    this.#ensureResources(width, height);
    const current = this.resources;
    const rayCount = width * height;
    await this.primaryPass.dispatch({
      camera, width, height, frameIndex,
      rayBuffer: current.rayBuffer
    });
    await this.pathPass.dispatch({
      sceneBVH, materialBuffer, materialTextureArray, materialCount, lightBuffer, lightCount,
      rayBuffer: current.rayBuffer,
      radianceBuffer: current.sampleRadianceBuffer,
      rayCount, frameIndex, environmentRadiance
    });
    await this.accumulatePass.dispatch({
      currentSampleBuffer: current.sampleRadianceBuffer,
      previousAverageBuffer: current.previousRadianceBuffer,
      nextAverageBuffer: current.nextRadianceBuffer,
      outputTexture: current.radianceTexture,
      width,
      height,
      sampleCount: Math.min(this.sampleCount, this.maxAccumulatedSamples - 1)
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Commit Path Tracing History" });
    encoder.copyBufferToBuffer(
      current.nextRadianceBuffer, 0,
      current.previousRadianceBuffer, 0,
      rayCount * RADIANCE_STRIDE_BYTES
    );
    this.device.queue.submit([encoder.finish()]);
    this.sampleCount = Math.min(this.sampleCount + 1, this.maxAccumulatedSamples);
    return Object.freeze({
      radianceTexture: current.radianceTexture,
      width,
      height,
      sampleCount: this.sampleCount
    });
  }

  get radianceTexture() {
    this.#assertActive();
    return this.resources?.radianceTexture ?? null;
  }

  dispose() {
    if (this.disposed) return;
    this.primaryPass.dispose();
    this.pathPass.dispose();
    this.accumulatePass.dispose();
    this.#releaseResources();
    this.device = null;
    this.disposed = true;
  }
}
