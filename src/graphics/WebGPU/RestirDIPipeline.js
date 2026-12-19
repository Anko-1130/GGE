import { RestirDirectCandidatePass } from "./RestirDirectCandidatePass.js";
import { RestirReservoirPass } from "./RestirReservoirPass.js";
import { RestirTemporalSpatialPass } from "./RestirTemporalSpatialPass.js";
import { RestirShadowRayPass } from "./RestirShadowRayPass.js";
import { SceneBVHRayQueryPass } from "./SceneBVHRayQueryPass.js";
import { RestirDirectResolvePass } from "./RestirDirectResolvePass.js";
import { RestirDenoisePass } from "./RestirDenoisePass.js";

const BUFFER_USAGE = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
const RESERVOIR_BYTES = 16;
const RAY_BYTES = 32;
const HIT_BYTES = 64;
const RADIANCE_BYTES = 16;
const CANDIDATE_BYTES = 32;
const PIXEL_RANGE_BYTES = 8;

function requireBuffer(device, buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes) {
    throw new RangeError("ReSTIR DI " + label + " GPUBuffer is missing or too small.");
  }
  if (bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
    throw new RangeError("ReSTIR DI " + label + " buffer exceeds the active WebGPU storage limits.");
  }
}

function requirePositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) {
    throw new RangeError("ReSTIR DI " + label + " must be a positive uint32.");
  }
}

/**
 * End-to-end ReSTIR DI schedule. The caller supplies the current-frame surface
 * and light tables, reprojection map, four spatial neighbors per pixel, and
 * the packed scene TLAS/BLAS buffers. The pipeline owns all transient and
 * temporal history resources and submits each stage in dependency order.
 */
export class RestirDIPipeline {
  constructor(device, {
    maxSampleCount = 32,
    candidatesPerPixel = 8,
    historyWeight = 0.88,
    rayBias = 0.001
  } = {}) {
    if (!device) throw new TypeError("RestirDIPipeline requires a GPUDevice.");
    requirePositiveInteger(candidatesPerPixel, "candidatesPerPixel");
    if (candidatesPerPixel > 64) {
      throw new RangeError("ReSTIR DI candidatesPerPixel must not exceed 64.");
    }
    if (!Number.isFinite(historyWeight) || historyWeight < 0 || historyWeight > 0.98) {
      throw new RangeError("ReSTIR DI historyWeight must be in [0, 0.98].");
    }
    this.device = device;
    this.candidatesPerPixel = candidatesPerPixel;
    this.historyWeight = historyWeight;
    this.candidatePass = new RestirDirectCandidatePass(device);
    this.reservoirPass = new RestirReservoirPass(device, { maxSampleCount });
    this.reusePass = new RestirTemporalSpatialPass(device, { maxSampleCount });
    this.shadowPass = new RestirShadowRayPass(device, { rayBias });
    this.sceneQueryPass = new SceneBVHRayQueryPass(device);
    this.resolvePass = new RestirDirectResolvePass(device);
    this.denoisePass = new RestirDenoisePass(device, { historyWeight });
    this.buffers = null;
    this.width = 0;
    this.height = 0;
    this.candidateCount = 0;
    this.historyValid = false;
    this.frameIndex = 0;
    this.disposed = false;
  }

  #assertActive() {
    if (this.disposed) throw new Error("RestirDIPipeline has been disposed.");
  }

  #allocateBuffer(label, size) {
    if (!Number.isSafeInteger(size) || size < 4 ||
        size > this.device.limits.maxBufferSize ||
        size > this.device.limits.maxStorageBufferBindingSize) {
      throw new RangeError("ReSTIR DI " + label + " allocation exceeds the active WebGPU limits.");
    }
    return this.device.createBuffer({
      label: "GGE ReSTIR DI " + label,
      size: Math.ceil(size / 4) * 4,
      usage: BUFFER_USAGE
    });
  }

  #releaseBuffers() {
    if (!this.buffers) return;
    for (const buffer of Object.values(this.buffers)) buffer?.destroy();
    this.buffers = null;
    this.width = 0;
    this.height = 0;
    this.candidateCount = 0;
    this.historyValid = false;
  }

  #ensureBuffers(width, height) {
    if (this.buffers && this.width === width && this.height === height) return;
    this.#releaseBuffers();
    const pixelCount = width * height;
    const candidateCount = pixelCount * this.candidatesPerPixel;
    requirePositiveInteger(pixelCount, "pixelCount");
    requirePositiveInteger(candidateCount, "candidateCount");
    const buffers = {};
    try {
      buffers.candidates = this.#allocateBuffer("Candidates", candidateCount * CANDIDATE_BYTES);
      buffers.pixelRanges = this.#allocateBuffer("Pixel Ranges", pixelCount * PIXEL_RANGE_BYTES);
      buffers.currentReservoirs = this.#allocateBuffer("Current Reservoirs", pixelCount * RESERVOIR_BYTES);
      buffers.temporalReservoirs = this.#allocateBuffer("Temporal Reservoirs", pixelCount * RESERVOIR_BYTES);
      buffers.previousReservoirs = this.#allocateBuffer("Previous Reservoirs", pixelCount * RESERVOIR_BYTES);
      buffers.shadowRays = this.#allocateBuffer("Visibility Rays", pixelCount * RAY_BYTES);
      buffers.visibilityHits = this.#allocateBuffer("Visibility Hits", pixelCount * HIT_BYTES);
      buffers.directRadiance = this.#allocateBuffer("Direct Radiance", pixelCount * RADIANCE_BYTES);
      buffers.denoisedRadiance = this.#allocateBuffer("Denoised Radiance", pixelCount * RADIANCE_BYTES);
      buffers.historyRadiance = this.#allocateBuffer("Radiance History", pixelCount * RADIANCE_BYTES);
    } catch (error) {
      for (const buffer of Object.values(buffers)) buffer.destroy();
      throw error;
    }
    this.buffers = buffers;
    this.width = width;
    this.height = height;
    this.candidateCount = candidateCount;
    this.historyValid = false;
  }

  invalidateHistory() {
    this.#assertActive();
    this.historyValid = false;
  }

  async render({
    width,
    height,
    surfaceBuffer,
    lightBuffer,
    lightCount,
    reprojectedPixelBuffer,
    spatialNeighborBuffer,
    sceneBVH,
    frameIndex = this.frameIndex
  } = {}) {
    this.#assertActive();
    requirePositiveInteger(width, "width");
    requirePositiveInteger(height, "height");
    if (width > this.device.limits.maxTextureDimension2D ||
        height > this.device.limits.maxTextureDimension2D) {
      throw new RangeError("ReSTIR DI viewport dimensions exceed the GPU 2D limit.");
    }
    requirePositiveInteger(lightCount, "lightCount");
    requirePositiveInteger(frameIndex + 1, "frameIndex + 1");
    const pixelCount = width * height;
    requireBuffer(this.device, surfaceBuffer, pixelCount * 64, "surface input");
    requireBuffer(this.device, lightBuffer, lightCount * 64, "light input");
    requireBuffer(this.device, reprojectedPixelBuffer, pixelCount * 4, "reprojection map");
    requireBuffer(this.device, spatialNeighborBuffer, pixelCount * 16, "spatial neighbor map");
    if (!sceneBVH || typeof sceneBVH !== "object") throw new TypeError("ReSTIR DI requires packed scene TLAS/BLAS buffers.");
    for (const [key, label] of [
      ["tlasNodeCount", "TLAS node count"],
      ["blasNodeCount", "BLAS node count"],
      ["triangleCount", "triangle count"],
      ["instanceCount", "instance count"],
      ["instanceIndexCount", "instance index count"]
    ]) requirePositiveInteger(sceneBVH[key], label);
    this.#ensureBuffers(width, height);
    const buffers = this.buffers;

    await this.candidatePass.dispatch({
      surfaceBuffer, lightBuffer,
      candidateBuffer: buffers.candidates,
      pixelRangeBuffer: buffers.pixelRanges,
      pixelCount, lightCount,
      candidatesPerPixel: this.candidatesPerPixel,
      frameIndex
    });
    await this.reservoirPass.dispatch({
      candidateBuffer: buffers.candidates,
      pixelRangeBuffer: buffers.pixelRanges,
      reservoirBuffer: buffers.currentReservoirs,
      pixelCount,
      candidateCount: this.candidateCount,
      frameIndex
    });
    await this.reusePass.dispatch({
      currentReservoirBuffer: buffers.currentReservoirs,
      previousReservoirBuffer: buffers.previousReservoirs,
      reprojectedPixelBuffer,
      spatialNeighborBuffer,
      surfaceBuffer,
      lightBuffer,
      outputReservoirBuffer: buffers.temporalReservoirs,
      pixelCount,
      lightCount,
      frameIndex
    });
    await this.shadowPass.dispatch({
      surfaceBuffer,
      lightBuffer,
      reservoirBuffer: buffers.temporalReservoirs,
      rayBuffer: buffers.shadowRays,
      pixelCount,
      lightCount
    });
    await this.sceneQueryPass.dispatch({
      ...sceneBVH,
      rayBuffer: buffers.shadowRays,
      hitBuffer: buffers.visibilityHits,
      rayCount: pixelCount
    });
    await this.resolvePass.dispatch({
      surfaceBuffer,
      lightBuffer,
      reservoirBuffer: buffers.temporalReservoirs,
      visibilityHitBuffer: buffers.visibilityHits,
      radianceBuffer: buffers.directRadiance,
      pixelCount,
      lightCount
    });
    this.denoisePass.historyWeight = this.historyValid ? this.historyWeight : 0;
    await this.denoisePass.dispatch({
      currentRadianceBuffer: buffers.directRadiance,
      historyRadianceBuffer: buffers.historyRadiance,
      reprojectedPixelBuffer,
      surfaceBuffer,
      outputRadianceBuffer: buffers.denoisedRadiance,
      width,
      height,
      frameIndex
    });

    const copy = this.device.createCommandEncoder({ label: "GGE ReSTIR DI Temporal History Update" });
    copy.copyBufferToBuffer(buffers.temporalReservoirs, 0, buffers.previousReservoirs, 0, pixelCount * RESERVOIR_BYTES);
    copy.copyBufferToBuffer(buffers.denoisedRadiance, 0, buffers.historyRadiance, 0, pixelCount * RADIANCE_BYTES);
    this.device.queue.submit([copy.finish()]);
    this.historyValid = true;
    this.frameIndex = (frameIndex + 1) >>> 0;
    return Object.freeze({
      radianceBuffer: buffers.denoisedRadiance,
      reservoirBuffer: buffers.temporalReservoirs,
      visibilityHitBuffer: buffers.visibilityHits,
      pixelCount,
      candidateCount: this.candidateCount
    });
  }

  dispose() {
    if (this.disposed) return;
    this.candidatePass.dispose();
    this.reservoirPass.dispose();
    this.reusePass.dispose();
    this.shadowPass.dispose();
    this.sceneQueryPass.dispose();
    this.resolvePass.dispose();
    this.denoisePass.dispose();
    this.#releaseBuffers();
    this.device = null;
    this.disposed = true;
  }
}
