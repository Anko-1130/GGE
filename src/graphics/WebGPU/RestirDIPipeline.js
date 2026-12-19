import { RestirDirectCandidatePass } from "./RestirDirectCandidatePass.js";
import { RestirReservoirPass } from "./RestirReservoirPass.js";
import { RESTIR_RESERVOIR_STRIDE_BYTES } from "./RestirReservoirLayout.js";
import { RestirTemporalSpatialPass } from "./RestirTemporalSpatialPass.js";
import { RestirShadowRayPass } from "./RestirShadowRayPass.js";
import { SceneBVHRayQueryPass, SCENE_BVH_RAY_STRIDE_BYTES, SCENE_BVH_HIT_STRIDE_BYTES } from "./SceneBVHRayQueryPass.js";
import { RestirDirectResolvePass } from "./RestirDirectResolvePass.js";
import { RestirDenoisePass } from "./RestirDenoisePass.js";
import { PathTracingAccumulatePass } from "./PathTracingAccumulatePass.js";
import { RESTIR_CANDIDATE_STRIDE_BYTES, RESTIR_PIXEL_RANGE_STRIDE_BYTES } from "./RestirReservoirLayout.js";
import { RESTIR_SURFACE_STRIDE_BYTES } from "./RestirCandidateLayout.js";
const USAGE = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
function positive(value, label) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) throw new RangeError("ReSTIR DI " + label + " must be a positive uint32.");
}
function requireBuffer(device, buffer, bytes, label) {
  if (!buffer || !Number.isSafeInteger(buffer.size) || buffer.size < bytes ||
      bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
    throw new RangeError("ReSTIR DI " + label + " buffer is missing or exceeds GPU limits.");
  }
}
/** End-to-end ReSTIR DI: fresh candidates, reservoir selection, temporal/spatial reuse,
 * scene-TLAS visibility, BRDF resolve, temporal denoising and linear-HDR accumulation. */
export class RestirDIPipeline {
  constructor(device, { candidatesPerPixel = 8, maxSampleCount = 32, historyWeight = 0.88, rayBias = 0.001 } = {}) {
    if (!device) throw new TypeError("RestirDIPipeline requires a GPUDevice.");
    positive(candidatesPerPixel, "candidatesPerPixel"); positive(maxSampleCount, "maxSampleCount");
    if (candidatesPerPixel > 64) throw new RangeError("ReSTIR DI candidatesPerPixel cannot exceed 64.");
    this.device = device; this.candidatesPerPixel = candidatesPerPixel; this.maxSampleCount = maxSampleCount;
    this.candidatePass = new RestirDirectCandidatePass(device);
    this.reservoirPass = new RestirReservoirPass(device, { maxSampleCount });
    this.reusePass = new RestirTemporalSpatialPass(device, { maxSampleCount });
    this.shadowPass = new RestirShadowRayPass(device, { rayBias });
    this.sceneQueryPass = new SceneBVHRayQueryPass(device);
    this.resolvePass = new RestirDirectResolvePass(device);
    this.denoisePass = new RestirDenoisePass(device, { historyWeight });
    this.accumulatePass = new PathTracingAccumulatePass(device);
    this.historyWeight = historyWeight; this.resources = null; this.width = 0; this.height = 0;
    this.frameIndex = 0; this.sampleCount = 0; this.historyValid = false; this.disposed = false;
  }
  #assertActive() { if (this.disposed) throw new Error("RestirDIPipeline has been disposed."); }
  #buffer(label, size) {
    if (!Number.isSafeInteger(size) || size < 4 || size > this.device.limits.maxStorageBufferBindingSize || size > this.device.limits.maxBufferSize) {
      throw new RangeError("ReSTIR DI " + label + " exceeds active GPU buffer limits.");
    }
    return this.device.createBuffer({ label: "GGE ReSTIR DI " + label, size: Math.ceil(size / 4) * 4, usage: USAGE });
  }
  #release() {
    if (!this.resources) return;
    for (const resource of Object.values(this.resources)) resource?.destroy?.();
    this.resources = null; this.width = 0; this.height = 0; this.frameIndex = 0; this.sampleCount = 0; this.historyValid = false;
  }
  #ensure(width, height) {
    if (this.resources && this.width === width && this.height === height) return;
    this.#release();
    const pixels = width * height; const candidates = pixels * this.candidatesPerPixel;
    positive(pixels, "pixel count"); positive(candidates, "candidate count");
    const r = {};
    try {
      r.candidates = this.#buffer("Candidates", candidates * RESTIR_CANDIDATE_STRIDE_BYTES);
      r.ranges = this.#buffer("Pixel Ranges", pixels * RESTIR_PIXEL_RANGE_STRIDE_BYTES);
      r.currentReservoirs = this.#buffer("Fresh Reservoirs", pixels * RESTIR_RESERVOIR_STRIDE_BYTES);
      r.previousReservoirs = this.#buffer("Previous Reservoirs", pixels * RESTIR_RESERVOIR_STRIDE_BYTES);
      r.temporalReservoirs = this.#buffer("Reused Reservoirs", pixels * RESTIR_RESERVOIR_STRIDE_BYTES);
      r.rays = this.#buffer("Visibility Rays", pixels * SCENE_BVH_RAY_STRIDE_BYTES);
      r.hits = this.#buffer("Visibility Hits", pixels * SCENE_BVH_HIT_STRIDE_BYTES);
      r.radiance = this.#buffer("Resolved Radiance", pixels * 16);
      r.denoised = this.#buffer("Denoised Radiance", pixels * 16);
      r.denoiseHistory = this.#buffer("Denoise History", pixels * 16);
      r.accumulationA = this.#buffer("Accumulation History A", pixels * 16);
      r.accumulationB = this.#buffer("Accumulation History B", pixels * 16);
      r.outputTexture = this.device.createTexture({
        label: "GGE ReSTIR DI Linear HDR Output", size: { width, height, depthOrArrayLayers: 1 },
        format: "rgba16float", usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING
      });
    } catch (error) { for (const resource of Object.values(r)) resource?.destroy?.(); throw error; }
    const encoder = this.device.createCommandEncoder({ label: "GGE Clear ReSTIR DI History" });
    encoder.clearBuffer(r.previousReservoirs); encoder.clearBuffer(r.denoiseHistory);
    encoder.clearBuffer(r.accumulationA); encoder.clearBuffer(r.accumulationB);
    this.device.queue.submit([encoder.finish()]);
    this.resources = r; this.width = width; this.height = height;
  }
  async render({ width, height, surfaceBuffer, lightBuffer, lightCount, sceneBVH,
    reprojectedPixelBuffer, spatialNeighborBuffer, frameIndex = this.frameIndex } = {}) {
    this.#assertActive(); positive(width, "width"); positive(height, "height"); positive(lightCount, "lightCount");
    if (width > this.device.limits.maxTextureDimension2D || height > this.device.limits.maxTextureDimension2D) throw new RangeError("ReSTIR DI dimensions exceed GPU texture limits.");
    if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex > 0xffffffff) throw new RangeError("ReSTIR DI frameIndex must be a uint32.");
    const pixels = width * height; const candidateCount = pixels * this.candidatesPerPixel;
    requireBuffer(this.device, surfaceBuffer, pixels * RESTIR_SURFACE_STRIDE_BYTES, "surface");
    requireBuffer(this.device, lightBuffer, lightCount * 64, "light");
    requireBuffer(this.device, reprojectedPixelBuffer, pixels * 4, "reprojection map");
    requireBuffer(this.device, spatialNeighborBuffer, pixels * 16, "spatial neighbor map");
    if (!sceneBVH || typeof sceneBVH !== "object") throw new TypeError("ReSTIR DI requires packed scene TLAS/BLAS buffers.");
    for (const key of ["tlasNodeCount", "blasNodeCount", "triangleCount", "instanceCount", "instanceIndexCount"]) positive(sceneBVH[key], key);
    this.#ensure(width, height); const r = this.resources;
    await this.candidatePass.dispatch({ surfaceBuffer, lightBuffer, candidateBuffer: r.candidates, pixelRangeBuffer: r.ranges,
      pixelCount: pixels, lightCount, candidatesPerPixel: this.candidatesPerPixel, frameIndex });
    await this.reservoirPass.dispatch({ candidateBuffer: r.candidates, pixelRangeBuffer: r.ranges,
      reservoirBuffer: r.currentReservoirs, pixelCount: pixels, candidateCount, frameIndex });
    await this.reusePass.dispatch({ currentReservoirBuffer: r.currentReservoirs, previousReservoirBuffer: r.previousReservoirs,
      reprojectedPixelBuffer, spatialNeighborBuffer, surfaceBuffer, lightBuffer,
      outputReservoirBuffer: r.temporalReservoirs, pixelCount: pixels, lightCount, frameIndex });
    await this.shadowPass.dispatch({ surfaceBuffer, lightBuffer, reservoirBuffer: r.temporalReservoirs,
      rayBuffer: r.rays, pixelCount: pixels, lightCount });
    await this.sceneQueryPass.dispatch({ ...sceneBVH, rayBuffer: r.rays, hitBuffer: r.hits, rayCount: pixels });
    await this.resolvePass.dispatch({ surfaceBuffer, lightBuffer, reservoirBuffer: r.temporalReservoirs,
      visibilityHitBuffer: r.hits, radianceBuffer: r.radiance, pixelCount: pixels, lightCount });
    this.denoisePass.historyWeight = this.historyValid ? this.historyWeight : 0;
    await this.denoisePass.dispatch({ currentRadianceBuffer: r.radiance, historyRadianceBuffer: r.denoiseHistory,
      reprojectedPixelBuffer, surfaceBuffer, outputRadianceBuffer: r.denoised,
      width, height, frameIndex });
    await this.accumulatePass.dispatch({ currentSampleBuffer: r.denoised, previousAverageBuffer: r.accumulationA,
      nextAverageBuffer: r.accumulationB, outputTexture: r.outputTexture, width, height,
      sampleCount: Math.min(this.sampleCount, 65534) });
    const encoder = this.device.createCommandEncoder({ label: "GGE Commit ReSTIR DI History" });
    encoder.copyBufferToBuffer(r.temporalReservoirs, 0, r.previousReservoirs, 0, pixels * RESTIR_RESERVOIR_STRIDE_BYTES);
    encoder.copyBufferToBuffer(r.denoised, 0, r.denoiseHistory, 0, pixels * 16);
    encoder.copyBufferToBuffer(r.accumulationB, 0, r.accumulationA, 0, pixels * 16);
    this.device.queue.submit([encoder.finish()]);
    this.historyValid = true; this.frameIndex = (frameIndex + 1) >>> 0; this.sampleCount = Math.min(this.sampleCount + 1, 65535);
    return Object.freeze({ radianceTexture: r.outputTexture, width, height, frameIndex: this.frameIndex, mode: "di" });
  }
  resetHistory() {
    this.#assertActive(); this.historyValid = false; this.frameIndex = 0; this.sampleCount = 0;
    if (!this.resources) return;
    const encoder = this.device.createCommandEncoder({ label: "GGE Reset ReSTIR DI History" });
    encoder.clearBuffer(this.resources.previousReservoirs); encoder.clearBuffer(this.resources.denoiseHistory);
    encoder.clearBuffer(this.resources.accumulationA); encoder.clearBuffer(this.resources.accumulationB);
    this.device.queue.submit([encoder.finish()]);
  }
  dispose() {
    if (this.disposed) return;
    this.#release();
    for (const pass of [this.candidatePass, this.reservoirPass, this.reusePass, this.shadowPass,
      this.sceneQueryPass, this.resolvePass, this.denoisePass, this.accumulatePass]) pass.dispose();
    this.device = null; this.disposed = true;
  }
}
