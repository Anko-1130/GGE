import { PathTracingPass } from "./PathTracingPass.js";
import { PathTracingAccumulatePass } from "./PathTracingAccumulatePass.js";
import { SceneBVHRayQueryPass } from "./SceneBVHRayQueryPass.js";
import { RestirDenoisePass } from "./RestirDenoisePass.js";
import { RestirPathCandidateRayPass, RESTIR_PATH_RAY_STRIDE_BYTES } from "./RestirPathCandidateRayPass.js";
import { RestirPathCandidateEvalPass } from "./RestirPathCandidateEvalPass.js";
import {
  RestirPathReservoirSelectPass,
  RESTIR_PATH_CANDIDATE_STRIDE_BYTES,
  RESTIR_PATH_RESERVOIR_STRIDE_BYTES
} from "./RestirPathReservoirSelectPass.js";
import { RestirPathTemporalSpatialPass } from "./RestirPathTemporalSpatialPass.js";
import { RestirPathVisibilityPass } from "./RestirPathVisibilityPass.js";
import { RestirPathResolvePass } from "./RestirPathResolvePass.js";

const BUFFER_USAGE = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
const SURFACE_STRIDE_BYTES = 64;
const HIT_STRIDE_BYTES = 64;
const RADIANCE_STRIDE_BYTES = 16;

function positiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
    throw new RangeError("ReSTIR path pipeline " + label + " must be a positive uint32.");
  }
}

function requireBuffer(device, buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes ||
      bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
    throw new RangeError("ReSTIR path pipeline " + label + " GPUBuffer is missing or too small.");
  }
}

/**
 * Path-space reservoir pipeline shared by ReSTIR GI and ReSTIR PT.
 * GI traces a single secondary shading event (maxBounces=1); PT traces a
 * multi-bounce secondary subpath, including the random-walk BSSRDF path.
 * Each candidate stores its secondary vertex, full traced outgoing radiance,
 * and source path-space density so reused samples can be re-evaluated.
 */
export class RestirPathPipeline {
  constructor(device, {
    mode = "gi",
    candidatesPerPixel = 4,
    maxSampleCount = 32,
    maxBounces = mode === "pt" ? 6 : 2,
    maxSSSSteps = 32,
    historyWeight = 0.88,
    rayBias = 0.001,
    maxAccumulatedSamples = 65535,
    environmentRadiance = [0, 0, 0]
  } = {}) {
    if (!device) throw new TypeError("RestirPathPipeline requires a GPUDevice.");
    if (mode !== "gi" && mode !== "pt") throw new RangeError("ReSTIR path mode must be gi or pt.");
    positiveInteger(candidatesPerPixel, "candidatesPerPixel");
    positiveInteger(maxSampleCount, "maxSampleCount");
    if (candidatesPerPixel > 64) throw new RangeError("ReSTIR path candidatesPerPixel cannot exceed 64.");
    if (!Number.isSafeInteger(maxAccumulatedSamples) || maxAccumulatedSamples < 1) {
      throw new RangeError("ReSTIR path maxAccumulatedSamples must be positive.");
    }
    this.device = device;
    this.mode = mode;
    this.candidatesPerPixel = candidatesPerPixel;
    this.maxAccumulatedSamples = maxAccumulatedSamples;
    this.rayPass = new RestirPathCandidateRayPass(device, { rayBias });
    this.sceneQueryPass = new SceneBVHRayQueryPass(device);
    this.pathPass = new PathTracingPass(device, { maxBounces, maxSSSSteps, environmentRadiance });
    this.evalPass = new RestirPathCandidateEvalPass(device);
    this.selectPass = new RestirPathReservoirSelectPass(device, { maxSampleCount });
    this.reusePass = new RestirPathTemporalSpatialPass(device, { maxSampleCount });
    this.visibilityPass = new RestirPathVisibilityPass(device, { rayBias });
    this.resolvePass = new RestirPathResolvePass(device);
    this.denoisePass = new RestirDenoisePass(device, { historyWeight });
    this.accumulatePass = new PathTracingAccumulatePass(device);
    this.historyWeight = historyWeight;
    this.resources = null;
    this.width = 0;
    this.height = 0;
    this.frameIndex = 0;
    this.accumulatedSampleCount = 0;
    this.historyValid = false;
    this.disposed = false;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirPathPipeline has been disposed.");
  }

  #createBuffer(label, size) {
    if (!Number.isSafeInteger(size) || size < 4 ||
        size > this.device.limits.maxStorageBufferBindingSize ||
        size > this.device.limits.maxBufferSize) {
      throw new RangeError("ReSTIR path pipeline " + label + " exceeds active WebGPU buffer limits.");
    }
    return this.device.createBuffer({
      label: "GGE ReSTIR " + this.mode.toUpperCase() + " " + label,
      size: Math.ceil(size / 4) * 4,
      usage: BUFFER_USAGE
    });
  }

  #releaseResources() {
    if (!this.resources) return;
    for (const value of Object.values(this.resources)) {
      if (value?.destroy) value.destroy();
    }
    this.resources = null;
    this.width = 0;
    this.height = 0;
    this.frameIndex = 0;
    this.accumulatedSampleCount = 0;
    this.historyValid = false;
  }

  #ensureResources(width, height) {
    if (this.resources && this.width === width && this.height === height) return;
    this.#releaseResources();
    const pixelCount = width * height;
    const candidateCount = pixelCount * this.candidatesPerPixel;
    positiveInteger(pixelCount, "pixelCount");
    positiveInteger(candidateCount, "candidateCount");
    const candidateBytes = candidateCount * RESTIR_PATH_CANDIDATE_STRIDE_BYTES;
    const rayBytes = candidateCount * RESTIR_PATH_RAY_STRIDE_BYTES;
    const pixelRadianceBytes = pixelCount * RADIANCE_STRIDE_BYTES;
    const candidateRadianceBytes = candidateCount * RADIANCE_STRIDE_BYTES;
    const reservoirBytes = pixelCount * RESTIR_PATH_RESERVOIR_STRIDE_BYTES;
    const hitBytes = candidateCount * HIT_STRIDE_BYTES;
    const visibilityHitBytes = pixelCount * HIT_STRIDE_BYTES;
    const resources = {};
    try {
      resources.candidateRayBuffer = this.#createBuffer("Candidate Rays", rayBytes);
      resources.candidateHitBuffer = this.#createBuffer("Candidate Hits", hitBytes);
      resources.candidateRadianceBuffer = this.#createBuffer("Candidate Path Radiance", candidateRadianceBytes);
      resources.candidateBuffer = this.#createBuffer("Path Candidate Payloads", candidateBytes);
      resources.currentReservoirBuffer = this.#createBuffer("Current Path Reservoirs", reservoirBytes);
      resources.temporalReservoirBuffer = this.#createBuffer("Temporal Path Reservoirs", reservoirBytes);
      resources.previousReservoirBuffer = this.#createBuffer("Previous Path Reservoirs", reservoirBytes);
      resources.visibilityRayBuffer = this.#createBuffer("Path Visibility Rays", pixelCount * RADIANCE_STRIDE_BYTES * 2);
      resources.visibilityHitBuffer = this.#createBuffer("Path Visibility Hits", visibilityHitBytes);
      resources.radianceBuffer = this.#createBuffer("Resolved Path Radiance", pixelRadianceBytes);
      resources.denoisedRadianceBuffer = this.#createBuffer("Denoised Path Radiance", pixelRadianceBytes);
      resources.denoiseHistoryBuffer = this.#createBuffer("Path Denoise History", pixelRadianceBytes);
      resources.accumulationA = this.#createBuffer("Accumulation History A", pixelRadianceBytes);
      resources.accumulationB = this.#createBuffer("Accumulation History B", pixelRadianceBytes);
      resources.outputTexture = this.device.createTexture({
        label: "GGE ReSTIR " + this.mode.toUpperCase() + " Linear HDR Output",
        size: { width, height, depthOrArrayLayers: 1 },
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
      });
    } catch (error) {
      for (const value of Object.values(resources)) value?.destroy?.();
      throw error;
    }
    this.device.queue.submit([(() => {
      const encoder = this.device.createCommandEncoder({ label: "GGE Clear ReSTIR Path History" });
      encoder.clearBuffer(resources.previousReservoirBuffer);
      encoder.clearBuffer(resources.denoiseHistoryBuffer);
      encoder.clearBuffer(resources.accumulationA);
      encoder.clearBuffer(resources.accumulationB);
      return encoder.finish();
    })()]);
    this.resources = resources;
    this.width = width;
    this.height = height;
    this.frameIndex = 0;
    this.accumulatedSampleCount = 0;
    this.historyValid = false;
  }

  resetHistory() {
    this.#assertActive();
    this.historyValid = false;
    this.accumulatedSampleCount = 0;
    this.frameIndex = 0;
    if (!this.resources) return;
    const encoder = this.device.createCommandEncoder({ label: "GGE Reset ReSTIR Path Reservoir History" });
    encoder.clearBuffer(this.resources.previousReservoirBuffer);
    encoder.clearBuffer(this.resources.denoiseHistoryBuffer);
    encoder.clearBuffer(this.resources.accumulationA);
    encoder.clearBuffer(this.resources.accumulationB);
    this.device.queue.submit([encoder.finish()]);
  }

  async render({
    width,
    height,
    surfaceBuffer,
    lightBuffer,
    lightCount = 0,
    materialBuffer,
    materialTextureArray = null,
    materialCount,
    sceneBVH,
    reprojectedPixelBuffer,
    spatialNeighborBuffer,
    frameIndex = this.frameIndex
  } = {}) {
    this.#assertActive();
    positiveInteger(width, "width");
    positiveInteger(height, "height");
    if (width > this.device.limits.maxTextureDimension2D ||
        height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("ReSTIR path pipeline dimensions exceed GPU texture limits.");
    }
    positiveInteger(materialCount, "materialCount");
    if (!Number.isSafeInteger(lightCount) || lightCount < 0 || lightCount > 0xffffffff) {
      throw new RangeError("ReSTIR path lightCount must be a uint32.");
    }
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 0xffffffff) {
      throw new RangeError("ReSTIR path frameIndex must be a uint32.");
    }
    const pixelCount = width * height;
    const candidateCount = pixelCount * this.candidatesPerPixel;
    requireBuffer(this.device, surfaceBuffer, pixelCount * SURFACE_STRIDE_BYTES, "surface input");
    requireBuffer(this.device, materialBuffer, materialCount * 96, "material table");
    if (lightCount > 0) requireBuffer(this.device, lightBuffer, lightCount * 64, "light table");
    requireBuffer(this.device, reprojectedPixelBuffer, pixelCount * 4, "reprojection map");
    requireBuffer(this.device, spatialNeighborBuffer, pixelCount * 16, "spatial neighbor map");
    if (!sceneBVH || typeof sceneBVH !== "object") {
      throw new TypeError("ReSTIR path pipeline requires packed scene TLAS/BLAS buffers.");
    }
    for (const key of ["tlasNodeCount", "blasNodeCount", "triangleCount", "instanceCount", "instanceIndexCount"]) {
      positiveInteger(sceneBVH[key], key);
    }
    this.#ensureResources(width, height);
    const resources = this.resources;

    await this.rayPass.dispatch({
      surfaceBuffer,
      rayBuffer: resources.candidateRayBuffer,
      pixelCount,
      candidatesPerPixel: this.candidatesPerPixel,
      frameIndex
    });
    await this.sceneQueryPass.dispatch({
      ...sceneBVH,
      rayBuffer: resources.candidateRayBuffer,
      hitBuffer: resources.candidateHitBuffer,
      rayCount: candidateCount
    });
    await this.pathPass.dispatch({
      sceneBVH,
      materialBuffer,
      materialTextureArray,
      lightBuffer,
      lightCount,
      rayBuffer: resources.candidateRayBuffer,
      radianceBuffer: resources.candidateRadianceBuffer,
      rayCount: candidateCount,
      materialCount,
      frameIndex
    });
    await this.evalPass.dispatch({
      surfaceBuffer,
      rayBuffer: resources.candidateRayBuffer,
      hitBuffer: resources.candidateHitBuffer,
      pathRadianceBuffer: resources.candidateRadianceBuffer,
      candidateBuffer: resources.candidateBuffer,
      pixelCount,
      candidatesPerPixel: this.candidatesPerPixel
    });
    await this.selectPass.dispatch({
      candidateBuffer: resources.candidateBuffer,
      reservoirBuffer: resources.currentReservoirBuffer,
      pixelCount,
      candidatesPerPixel: this.candidatesPerPixel,
      frameIndex
    });
    await this.reusePass.dispatch({
      currentReservoirBuffer: resources.currentReservoirBuffer,
      previousReservoirBuffer: resources.previousReservoirBuffer,
      reprojectedPixelBuffer,
      spatialNeighborBuffer,
      surfaceBuffer,
      outputReservoirBuffer: resources.temporalReservoirBuffer,
      pixelCount,
      frameIndex
    });
    await this.visibilityPass.dispatch({
      surfaceBuffer,
      reservoirBuffer: resources.temporalReservoirBuffer,
      visibilityRayBuffer: resources.visibilityRayBuffer,
      pixelCount
    });
    await this.sceneQueryPass.dispatch({
      ...sceneBVH,
      rayBuffer: resources.visibilityRayBuffer,
      hitBuffer: resources.visibilityHitBuffer,
      rayCount: pixelCount
    });
    await this.resolvePass.dispatch({
      surfaceBuffer,
      reservoirBuffer: resources.temporalReservoirBuffer,
      visibilityHitBuffer: resources.visibilityHitBuffer,
      radianceBuffer: resources.radianceBuffer,
      pixelCount
    });
    this.denoisePass.historyWeight = this.historyValid ? this.historyWeight : 0;
    await this.denoisePass.dispatch({
      currentRadianceBuffer: resources.radianceBuffer,
      historyRadianceBuffer: resources.denoiseHistoryBuffer,
      reprojectedPixelBuffer,
      surfaceBuffer,
      outputRadianceBuffer: resources.denoisedRadianceBuffer,
      width,
      height,
      frameIndex
    });
    await this.accumulatePass.dispatch({
      currentSampleBuffer: resources.denoisedRadianceBuffer,
      previousAverageBuffer: resources.accumulationA,
      nextAverageBuffer: resources.accumulationB,
      outputTexture: resources.outputTexture,
      width,
      height,
      sampleCount: Math.min(this.accumulatedSampleCount, this.maxAccumulatedSamples - 1)
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE Commit ReSTIR Path Histories" });
    encoder.copyBufferToBuffer(resources.temporalReservoirBuffer, 0,
      resources.previousReservoirBuffer, 0, pixelCount * RESTIR_PATH_RESERVOIR_STRIDE_BYTES);
    encoder.copyBufferToBuffer(resources.denoisedRadianceBuffer, 0,
      resources.denoiseHistoryBuffer, 0, pixelRadianceBytesForCopy(pixelCount));
    encoder.copyBufferToBuffer(resources.accumulationB, 0,
      resources.accumulationA, 0, pixelCount * RADIANCE_STRIDE_BYTES);
    this.device.queue.submit([encoder.finish()]);
    this.historyValid = true;
    this.frameIndex = (frameIndex + 1) >>> 0;
    this.accumulatedSampleCount = Math.min(this.accumulatedSampleCount + 1, this.maxAccumulatedSamples);
    return Object.freeze({
      mode: this.mode,
      radianceTexture: resources.outputTexture,
      width,
      height,
      sampleCount: this.accumulatedSampleCount,
      candidateCount
    });
  }

  get radianceTexture() {
    this.#assertActive();
    return this.resources?.outputTexture ?? null;
  }

  dispose() {
    if (this.disposed) return;
    this.rayPass.dispose();
    this.sceneQueryPass.dispose();
    this.pathPass.dispose();
    this.evalPass.dispose();
    this.selectPass.dispose();
    this.reusePass.dispose();
    this.visibilityPass.dispose();
    this.resolvePass.dispose();
    this.denoisePass.dispose();
    this.accumulatePass.dispose();
    this.#releaseResources();
    this.device = null;
    this.disposed = true;
  }
}

function pixelRadianceBytesForCopy(pixelCount) {
  return pixelCount * RADIANCE_STRIDE_BYTES;
}
