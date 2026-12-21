import { Color, PerspectiveCamera, Scene } from "three/webgpu";
import { createStrictWebGPURenderer } from "./Renderer/StrictWebGPURenderer.js";
import { getNativePixelRatio } from "./Renderer/NativePixelRatio.js";
import { World } from "./ECS/World.js";
import { SystemScheduler } from "./ECS/SystemScheduler.js";
import { GraphicsPluginRegistry } from "./GraphicsPluginRegistry.js";
import { GPUResourceRegistry } from "./Resources/GPUResourceRegistry.js";
import { RenderGraph } from "../graphics/RenderGraph/RenderGraph.js";
import { HDRPipeline } from "../graphics/PostProcessing/HDRPipeline.js";
import { createHDRPipelineConfig } from "../graphics/PostProcessing/HDRPipelineConfig.js";
import { DDGIMaterialBridge } from "../graphics/GI/DDGIMaterialBridge.js";
import { fillDDGIEnvironmentMisses } from "../graphics/GI/DDGIUpdate.js";

const MAX_DELTA_SECONDS = 0.1;

export class Engine {
  constructor({ viewport, onStatus = () => {}, onError = () => {}, onFrame = null, hdrOptions = {} } = {}) {
    if (!viewport) throw new TypeError("Engine requires a viewport element.");
    this.viewport = viewport;
    this.onStatus = onStatus;
    this.onError = onError;
    this.onFrame = typeof onFrame === "function" ? onFrame : null;
    this.hdrOptions = createHDRPipelineConfig(hdrOptions);
    this.world = new World();
    this.systems = new SystemScheduler();
    this.plugins = new GraphicsPluginRegistry();
    this.resources = new GPUResourceRegistry();
    this.scene = new Scene();
    this.scene.background = new Color("#080b11");
    this.camera = new PerspectiveCamera(55, 1, 0.05, 1200);
    this.camera.position.set(7.2, 5.4, 9.2);
    this.renderer = null;
    this.device = null;
    this.adapter = null;
    this.capabilities = null;
    this.controls = null;
    this.renderGraph = null;
    this.hdrPipeline = null;
    this.ddgiMaterialBridge = new DDGIMaterialBridge();
    this.ddgiMaterialBridge.onActivationChanged = () => {
      const materials = new Set();
      this.scene?.traverse((object) => {
        if (Array.isArray(object.material)) {
          object.material.forEach((material) => materials.add(material));
        } else if (object.material) {
          materials.add(object.material);
        }
      });
      for (const material of materials) material.needsUpdate = true;
    };
    this.ddgiUpdatePasses = new Set();
    this.restirReservoirPasses = new Set();
    this.restirDirectCandidatePasses = new Set();
    this.restirTemporalSpatialPasses = new Set();
    this.restirDIPipelines = new Set();
    this.froxelVolumePasses = new Set();
    this.froxelPipelines = new Set();
    this.froxelBinding = null;
    this.pathTracingPipelines = new Set();
    this.pathTracingBinding = null;
    this.restirPathPipelines = new Set();
    this.indirectLightingBindings = new Map();
    this.sceneBVHUploads = new Set();
    this.pathTracingMaterialUploads = new Set();
    this.pathTracingTextureUploads = new Set();
    this.softwareBVHRayQueryPasses = new Set();
    this.sceneBVHRayQueryPasses = new Set();
    this.sdfRayMarchPasses = new Set();
    this.physicalDepthOfFieldPasses = new Set();
    this.airyDiffractionPasses = new Set();
    this.froxelLightingInjectionPasses = new Set();
    this.resizeObserver = null;
    this.frameHandle = 0;
    this.lastFrameTime = 0;
    this.frameNumber = 0;
    this.initialized = false;
    this.initializePromise = null;
    this.disposePromise = null;
    this.running = false;
    this.disposed = false;
    this._frame = this._frame.bind(this);
    this._handleResize = this._handleResize.bind(this);
  }

  initialize() {
    if (this.initialized) return Promise.resolve(this);
    if (this.disposed) return Promise.reject(new Error("A disposed GGE Engine cannot be initialized."));
    if (this.initializePromise) return this.initializePromise;

    const operation = this.#initializeInternal();
    this.initializePromise = operation;
    operation.finally(() => {
      if (this.initializePromise === operation) this.initializePromise = null;
    }).catch(() => {});
    return operation;
  }

  async #initializeInternal() {
    if (this.initialized) return this;
    if (this.disposed) throw new Error("A disposed GGE Engine cannot be initialized.");
    this.onStatus("ACQUIRING GPU DEVICE");
    let gpu = null;
    try {
      gpu = await createStrictWebGPURenderer({
        powerPreference: "high-performance",
        antialias: true,
        onDeviceLost: (details) => {
          this.running = false;
          this.onStatus("GPU DEVICE LOST", "error");
          this.onError(new Error(`WebGPU device lost: ${details.message || details.reason || "unknown reason"}`));
        },
        onGpuError: (error) => this.onError(error)
      });
      if (this.disposed) throw new Error("GGE Engine was disposed during GPU device acquisition.");
      this.adapter = gpu.adapter;
      this.device = gpu.device;
      this.renderer = gpu.renderer;
      this.capabilities = gpu.capabilities;
      this.resources.attachDevice(this.device);
      this.renderer.domElement.className = "viewport__canvas";
      this.renderer.domElement.setAttribute("aria-label", "Graphics Game Engine scene viewport");
      this.viewport.append(this.renderer.domElement);

      this.renderGraph = new RenderGraph({ label: "GGE Main Frame" });
      this.renderGraph.importResource("canvas", {
        kind: "texture",
        format: this.capabilities.canvasFormat,
        external: true
      });
      const pluginContext = {
        engine: this,
        device: this.device,
        renderer: this.renderer,
        resources: this.resources,
        graph: this.renderGraph
      };
      await this.plugins.initialize(pluginContext);
      if (this.disposed) throw new Error("GGE Engine was disposed during plugin initialization.");

      this.#rebuildHDRPipeline();
      this.renderGraph.addPass("scene-main", {
        writes: ["canvas"],
        execute: () => this.hdrPipeline.render()
      });
      this.renderGraph.compile();
      this.renderGraph.allocate(this.device);

      this.resizeObserver = new ResizeObserver(this._handleResize);
      this.resizeObserver.observe(this.viewport);
      this._handleResize();
      this.initialized = true;
      this.onStatus("WEBGPU INITIALIZED");
      return this;
    } catch (error) {
      this.stop();
      this.resizeObserver?.disconnect();
      this.resizeObserver = null;
      const cleanupErrors = [];
      const pluginContext = {
        engine: this,
        device: this.device,
        renderer: this.renderer,
        resources: this.resources,
        graph: this.renderGraph
      };
      try { await this.plugins.dispose(pluginContext); }
      catch (cleanupError) { cleanupErrors.push(cleanupError); }
      try { this.hdrPipeline?.dispose(); }
      catch (cleanupError) { cleanupErrors.push(cleanupError); }
      try { this.renderGraph?.dispose(); }
      catch (cleanupError) { cleanupErrors.push(cleanupError); }
      try { this.ddgiMaterialBridge?.dispose(); }
      catch (cleanupError) { cleanupErrors.push(cleanupError); }
      try { this.world.dispose(); }
      catch (cleanupError) { cleanupErrors.push(cleanupError); }
      try { this.resources.disposeAll(); }
      catch (cleanupError) { cleanupErrors.push(cleanupError); }
      try { this.renderer?.dispose(); }
      catch (cleanupError) { cleanupErrors.push(cleanupError); }
      try { this.device?.destroy(); }
      catch (cleanupError) { cleanupErrors.push(cleanupError); }
      this.renderer?.domElement?.remove();
      gpu?.renderer?.domElement?.remove();
      this.hdrPipeline = null;
      this.renderGraph = null;
      this.renderer = null;
      this.device = null;
      this.adapter = null;
      this.capabilities = null;
      this.disposed = true;
      this.initialized = false;
      this.onStatus("WEBGPU INITIALIZATION FAILED", "error");
      if (cleanupErrors.length) {
        throw new AggregateError([error, ...cleanupErrors],
          "GGE WebGPU initialization failed and rollback was incomplete.");
      }
      throw error;
    }
  }

  #rebuildHDRPipeline() {
    if (!this.renderer) return;
    // Dispose first: HDRPipeline restores the renderer state it captured.
    // Creating the replacement before disposal lets the old pipeline restore
    // stale tone-mapping settings over the newly activated ACES 2 pipeline.
    this.hdrPipeline?.dispose();
    this.hdrPipeline = null;
    this.hdrPipeline = new HDRPipeline(
      this.renderer, this.scene, this.camera, this.hdrOptions, this.ddgiMaterialBridge, this.froxelBinding, this.pathTracingBinding,
      Array.from(this.indirectLightingBindings.values())
    );
  }

  setHDRPipelineOptions(options = {}) {
    if (!options || typeof options !== "object" || Array.isArray(options)) {
      throw new TypeError("HDR pipeline options must be an object.");
    }
    const merged = { ...this.hdrOptions, ...options };
    if (options.bloom && typeof options.bloom === "object" && !Array.isArray(options.bloom)) {
      merged.bloom = { ...this.hdrOptions.bloom, ...options.bloom };
    }
    if (options.optics && typeof options.optics === "object" && !Array.isArray(options.optics)) {
      merged.optics = { ...this.hdrOptions.optics, ...options.optics };
      for (const key of ["camera", "dof", "airy", "lensFlare", "chromaticAberration", "lensSystem"]) {
        if (options.optics[key] && typeof options.optics[key] === "object" && !Array.isArray(options.optics[key])) {
          merged.optics[key] = { ...this.hdrOptions.optics[key], ...options.optics[key] };
        }
      }
    }
    const validated = createHDRPipelineConfig(merged);
    this.hdrOptions = validated;
    if (this.renderer) this.#rebuildHDRPipeline();
    return validated;
  }

  setDDGIProbeVolume(volume, options = {}) {
    return this.ddgiMaterialBridge.setProbeVolume(volume, options);
  }

  updateDDGIFromGPUReadback(grid, readback, options = {}) {
    return this.ddgiMaterialBridge.updateFromGPUReadback(grid, readback, options);
  }

  prepareDDGIObservations(observations, missMask) {
    if (typeof this.sampleAtmosphereRadiance !== "function") {
      throw new Error("Atmosphere SH9 radiance is unavailable; initialize the atmosphere plugin first.");
    }
    return fillDDGIEnvironmentMisses(
      observations,
      missMask,
      (direction) => this.sampleAtmosphereRadiance(direction)
    );
  }

  async uploadDDGIObservations(updatePass, observations, {
    missMask = null,
    environmentMissMode = "zero"
  } = {}) {
    if (!updatePass || typeof updatePass.uploadObservations !== "function") {
      throw new TypeError("uploadDDGIObservations requires a DDGIUpdatePass.");
    }
    if (!["zero", "sample"].includes(environmentMissMode)) {
      throw new RangeError("DDGI environmentMissMode must be 'zero' or 'sample'.");
    }
    let prepared = observations;
    if (missMask !== null) {
      prepared = environmentMissMode === "sample"
        ? this.prepareDDGIObservations(observations, missMask)
        : fillDDGIEnvironmentMisses(observations, missMask, () => [0, 0, 0]);
    }
    await updatePass.uploadObservations(prepared);
    return prepared;
  }

  async updateDDGI(updatePass, grid, observations, {
    missMask = null,
    environmentMissMode = "zero",
    intensity = 1
  } = {}) {
    if (!updatePass || typeof updatePass.update !== "function" ||
        typeof updatePass.readback !== "function") {
      throw new TypeError("updateDDGI requires an initialized DDGIUpdatePass.");
    }
    if (!grid || !Number.isInteger(grid.count) || grid.count < 1 ||
        updatePass.options?.probeCount !== grid.count) {
      throw new RangeError("DDGI update pass probeCount must match the target ProbeGrid.");
    }
    if (!Number.isFinite(intensity) || intensity < 0 || intensity > 16) {
      throw new RangeError("DDGI material intensity must be finite and in [0, 16].");
    }
    await this.uploadDDGIObservations(updatePass, observations, { missMask, environmentMissMode });
    await updatePass.update();
    const readback = await updatePass.readback();
    return this.updateDDGIFromGPUReadback(grid, readback, { intensity });
  }

  clearDDGIProbeVolume() {
    return this.ddgiMaterialBridge.clearProbeVolume();
  }

  async createDDGIUpdatePass(options = {}) {
    if (!this.device) throw new Error("Initialize GGE before creating a DDGI update pass.");
    const { DDGIUpdatePass } = await import("../graphics/GI/DDGIUpdatePass.js");
    const updatePass = new DDGIUpdatePass(this.device, options);
    this.ddgiUpdatePasses.add(updatePass);
    return updatePass;
  }

  async createRestirReservoirPass(options = {}) {
    if (!this.device) throw new Error("Initialize GGE before creating a ReSTIR reservoir pass.");
    if (this.disposed) throw new Error("Cannot create a ReSTIR reservoir pass on a disposed GGE Engine.");
    const { RestirReservoirPass } = await import("../graphics/WebGPU/RestirReservoirPass.js");
    if (this.disposed) throw new Error("Cannot create a ReSTIR reservoir pass on a disposed GGE Engine.");
    const pass = new RestirReservoirPass(this.device, options);
    this.restirReservoirPasses.add(pass);
    return pass;
  }

  async createRestirDirectCandidatePass() {
    if (!this.device) throw new Error("Initialize GGE before creating a ReSTIR DI candidate pass.");
    if (this.disposed) throw new Error("Cannot create a ReSTIR DI candidate pass on a disposed GGE Engine.");
    const { RestirDirectCandidatePass } = await import("../graphics/WebGPU/RestirDirectCandidatePass.js");
    if (this.disposed) throw new Error("Cannot create a ReSTIR DI candidate pass on a disposed GGE Engine.");
    const pass = new RestirDirectCandidatePass(this.device);
    this.restirDirectCandidatePasses.add(pass);
    return pass;
  }

  async createRestirTemporalSpatialPass(options = {}) {
    if (!this.device) throw new Error("Initialize GGE before creating a ReSTIR reuse pass.");
    if (this.disposed) throw new Error("Cannot create a ReSTIR reuse pass on a disposed GGE Engine.");
    const { RestirTemporalSpatialPass } = await import("../graphics/WebGPU/RestirTemporalSpatialPass.js");
    if (this.disposed) throw new Error("Cannot create a ReSTIR reuse pass on a disposed GGE Engine.");
    const pass = new RestirTemporalSpatialPass(this.device, options);
    this.restirTemporalSpatialPasses.add(pass);
    return pass;
  }

  async createRestirDIPipeline(options = {}) {
    if (!this.device) throw new Error("Initialize GGE before creating the ReSTIR DI pipeline.");
    if (this.disposed) throw new Error("Cannot create a ReSTIR DI pipeline on a disposed GGE Engine.");
    const { RestirDIPipeline } = await import("../graphics/WebGPU/RestirDIPipeline.js");
    if (this.disposed) throw new Error("Cannot create a ReSTIR DI pipeline on a disposed GGE Engine.");
    const pipeline = new RestirDIPipeline(this.device, options);
    this.restirDIPipelines.add(pipeline);
    return pipeline;
  }

  async updateRestirDI(pipeline, options = {}) {
    if (!this.device || !this.renderer) throw new Error("Initialize GGE before updating ReSTIR DI lighting.");
    if (this.disposed) throw new Error("Cannot update ReSTIR DI lighting on a disposed GGE Engine.");
    if (!this.restirDIPipelines.has(pipeline)) {
      throw new TypeError("updateRestirDI requires a ReSTIR DI pipeline owned by this Engine.");
    }
    const width = options.width ?? Math.max(1, this.renderer.domElement.width);
    const height = options.height ?? Math.max(1, this.renderer.domElement.height);
    const result = await pipeline.render({ ...options, width, height });
    const previousBinding = this.indirectLightingBindings.get(pipeline);
    if (!previousBinding ||
        previousBinding.texture !== result.radianceTexture ||
        previousBinding.width !== result.width ||
        previousBinding.height !== result.height) {
      this.indirectLightingBindings.set(pipeline, Object.freeze({
        texture: result.radianceTexture,
        width: result.width,
        height: result.height,
        mode: result.mode
      }));
      this.#rebuildHDRPipeline();
    }
    return result;
  }

  async createRestirGIPipeline(options = {}) {
    if (!this.device) throw new Error("Initialize GGE before creating a ReSTIR GI pipeline.");
    if (this.disposed) throw new Error("Cannot create a ReSTIR GI pipeline on a disposed GGE Engine.");
    const { RestirPathPipeline } = await import("../graphics/WebGPU/RestirPathPipeline.js");
    if (this.disposed) throw new Error("Cannot create a ReSTIR GI pipeline on a disposed GGE Engine.");
    const pipeline = new RestirPathPipeline(this.device, { ...options, mode: "gi" });
    this.restirPathPipelines.add(pipeline);
    return pipeline;
  }

  async createRestirPTPipeline(options = {}) {
    if (!this.device) throw new Error("Initialize GGE before creating a ReSTIR PT pipeline.");
    if (this.disposed) throw new Error("Cannot create a ReSTIR PT pipeline on a disposed GGE Engine.");
    const { RestirPathPipeline } = await import("../graphics/WebGPU/RestirPathPipeline.js");
    if (this.disposed) throw new Error("Cannot create a ReSTIR PT pipeline on a disposed GGE Engine.");
    const pipeline = new RestirPathPipeline(this.device, { ...options, mode: "pt" });
    this.restirPathPipelines.add(pipeline);
    return pipeline;
  }

  async updateRestirPath(pipeline, options = {}) {
    if (!this.device || !this.renderer) throw new Error("Initialize GGE before updating ReSTIR path lighting.");
    if (this.disposed) throw new Error("Cannot update ReSTIR path lighting on a disposed GGE Engine.");
    if (!this.restirPathPipelines.has(pipeline)) {
      throw new TypeError("updateRestirPath requires a ReSTIR GI/PT pipeline owned by this Engine.");
    }
    const width = options.width ?? Math.max(1, this.renderer.domElement.width);
    const height = options.height ?? Math.max(1, this.renderer.domElement.height);
    const result = await pipeline.render({ ...options, width, height });
    const previousBinding = this.indirectLightingBindings.get(pipeline);
    if (!previousBinding ||
        previousBinding.texture !== result.radianceTexture ||
        previousBinding.width !== result.width ||
        previousBinding.height !== result.height) {
      this.indirectLightingBindings.set(pipeline, Object.freeze({
        texture: result.radianceTexture,
        width: result.width,
        height: result.height,
        mode: result.mode
      }));
      this.#rebuildHDRPipeline();
    }
    return result;
  }

  clearRestirLighting(pipeline) {
    if (this.disposed) throw new Error("Cannot clear ReSTIR lighting on a disposed GGE Engine.");
    if (!this.indirectLightingBindings.delete(pipeline)) return;
    if (this.renderer) this.#rebuildHDRPipeline();
  }

  clearRestirDILighting() {
    if (this.disposed) throw new Error("Cannot clear ReSTIR DI lighting on a disposed GGE Engine.");
    let changed = false;
    for (const pipeline of this.restirDIPipelines) changed = this.indirectLightingBindings.delete(pipeline) || changed;
    if (changed && this.renderer) this.#rebuildHDRPipeline();
  }

  clearRestirPathLighting() {
    if (this.disposed) throw new Error("Cannot clear ReSTIR path lighting on a disposed GGE Engine.");
    let changed = false;
    for (const pipeline of this.restirPathPipelines) changed = this.indirectLightingBindings.delete(pipeline) || changed;
    if (changed && this.renderer) this.#rebuildHDRPipeline();
  }

  async uploadPathTracingTextureArray(options = {}) {
    if (!this.device) throw new Error("Initialize GGE before uploading path tracing texture arrays.");
    if (this.disposed) throw new Error("Cannot upload path tracing textures on a disposed GGE Engine.");
    const { uploadPathTracingTextureArray } = await import("../graphics/WebGPU/PathTracingMaterialLayout.js");
    const uploaded = uploadPathTracingTextureArray(this.device, options);
    this.pathTracingTextureUploads.add(uploaded);
    return uploaded;
  }

  async createPathTracingPipeline(options = {}) {
    if (!this.device) throw new Error("Initialize GGE before creating a path tracing pipeline.");
    if (this.disposed) throw new Error("Cannot create a path tracing pipeline on a disposed GGE Engine.");
    const { PathTracingPipeline } = await import("../graphics/WebGPU/PathTracingPipeline.js");
    if (this.disposed) throw new Error("Cannot create a path tracing pipeline on a disposed GGE Engine.");
    const pipeline = new PathTracingPipeline(this.device, options);
    this.pathTracingPipelines.add(pipeline);
    return pipeline;
  }

  async updatePathTracing(pipeline, options = {}) {
    if (!this.device || !this.renderer) throw new Error("Initialize GGE before updating path tracing.");
    if (this.disposed) throw new Error("Cannot update path tracing on a disposed GGE Engine.");
    if (!this.pathTracingPipelines.has(pipeline)) {
      throw new TypeError("updatePathTracing requires a PathTracingPipeline owned by this Engine.");
    }
    const width = options.width ?? Math.max(1, this.renderer.domElement.width);
    const height = options.height ?? Math.max(1, this.renderer.domElement.height);
    const result = await pipeline.render({
      ...options,
      camera: options.camera ?? this.camera,
      width,
      height
    });
    if (!this.pathTracingBinding || this.pathTracingBinding.texture !== result.radianceTexture ||
        this.pathTracingBinding.width !== result.width || this.pathTracingBinding.height !== result.height) {
      this.pathTracingBinding = Object.freeze({
        texture: result.radianceTexture,
        width: result.width,
        height: result.height
      });
      this.#rebuildHDRPipeline();
    }
    return result;
  }

  clearPathTracing() {
    if (this.disposed) throw new Error("Cannot clear path tracing on a disposed GGE Engine.");
    if (!this.pathTracingBinding) return;
    this.pathTracingBinding = null;
    if (this.renderer) this.#rebuildHDRPipeline();
  }

  async uploadSceneBVH(scene, options = {}) {
    if (!this.device) throw new Error("Initialize GGE before uploading a scene BVH.");
    if (this.disposed) throw new Error("Cannot upload a scene BVH on a disposed GGE Engine.");
    const { uploadSceneBVH } = await import("../graphics/WebGPU/SceneBVH.js");
    const uploaded = uploadSceneBVH(this.device, scene, options);
    this.sceneBVHUploads.add(uploaded);
    return uploaded;
  }

  async uploadPathTracingMaterials(materials, options = {}) {
    if (!this.device) throw new Error("Initialize GGE before uploading path tracing materials.");
    if (this.disposed) throw new Error("Cannot upload path tracing materials on a disposed GGE Engine.");
    const { uploadPathTracingMaterials } = await import("../graphics/WebGPU/PathTracingMaterialLayout.js");
    const uploaded = uploadPathTracingMaterials(this.device, materials, options);
    this.pathTracingMaterialUploads.add(uploaded);
    return uploaded;
  }

  async createFroxelPipeline(grid) {
    if (!this.device) throw new Error("Initialize GGE before creating a Froxel pipeline.");
    if (this.disposed) throw new Error("Cannot create a Froxel pipeline on a disposed GGE Engine.");
    const { FroxelPipeline } = await import("../graphics/Volumetrics/FroxelPipeline.js");
    if (this.disposed) throw new Error("Cannot create a Froxel pipeline on a disposed GGE Engine.");
    const pipeline = new FroxelPipeline(this.device, grid);
    this.froxelPipelines.add(pipeline);
    return pipeline;
  }

  async updateFroxels(pipeline, options = {}) {
    if (!this.device || !this.renderer) throw new Error("Initialize GGE before updating volumetric lighting.");
    if (this.disposed) throw new Error("Cannot update froxels on a disposed GGE Engine.");
    if (!this.froxelPipelines.has(pipeline)) {
      throw new TypeError("updateFroxels requires a FroxelPipeline owned by this Engine.");
    }
    await pipeline.initialize();
    const volumeTexture = await pipeline.update(options);
    if (!this.froxelBinding || this.froxelBinding.texture !== volumeTexture ||
        this.froxelBinding.grid !== pipeline.grid) {
      this.froxelBinding = Object.freeze({ texture: volumeTexture, grid: pipeline.grid });
      this.#rebuildHDRPipeline();
    }
    return volumeTexture;
  }

  clearFroxels() {
    if (this.disposed) throw new Error("Cannot clear froxels on a disposed GGE Engine.");
    if (!this.froxelBinding) return;
    this.froxelBinding = null;
    if (this.renderer) this.#rebuildHDRPipeline();
  }

  async createFroxelVolumePass(grid) {
    if (!this.device) throw new Error("Initialize GGE before creating a froxel volume pass.");
    if (this.disposed) throw new Error("Cannot create a froxel volume pass on a disposed GGE Engine.");
    const { FroxelVolumePass } = await import("../graphics/Volumetrics/FroxelVolumePass.js");
    if (this.disposed) throw new Error("Cannot create a froxel volume pass on a disposed GGE Engine.");
    const pass = new FroxelVolumePass(this.device, grid);
    this.froxelVolumePasses.add(pass);
    return pass;
  }

  async createSoftwareBVHRayQueryPass() {
    if (!this.device) throw new Error("Initialize GGE before creating a software BVH ray-query pass.");
    if (this.disposed) throw new Error("Cannot create a BVH ray-query pass on a disposed GGE Engine.");
    const { SoftwareBVHRayQueryPass } = await import("../graphics/WebGPU/SoftwareBVHRayQueryPass.js");
    if (this.disposed) throw new Error("Cannot create a BVH ray-query pass on a disposed GGE Engine.");
    const pass = new SoftwareBVHRayQueryPass(this.device);
    this.softwareBVHRayQueryPasses.add(pass);
    return pass;
  }

  async createSceneBVHRayQueryPass() {
    if (!this.device) throw new Error("Initialize GGE before creating a scene BVH ray-query pass.");
    if (this.disposed) throw new Error("Cannot create a scene BVH ray-query pass on a disposed GGE Engine.");
    const { SceneBVHRayQueryPass } = await import("../graphics/WebGPU/SceneBVHRayQueryPass.js");
    if (this.disposed) throw new Error("Cannot create a scene BVH ray-query pass on a disposed GGE Engine.");
    const pass = new SceneBVHRayQueryPass(this.device);
    this.sceneBVHRayQueryPasses.add(pass);
    return pass;
  }

  async createSDFRayMarchPass() {
    if (!this.device) throw new Error("Initialize GGE before creating an SDF ray-march pass.");
    if (this.disposed) throw new Error("Cannot create an SDF ray-march pass on a disposed GGE Engine.");
    const { SDFRayMarchPass } = await import("../graphics/WebGPU/SDFRayMarchPass.js");
    if (this.disposed) throw new Error("Cannot create an SDF ray-march pass on a disposed GGE Engine.");
    const pass = new SDFRayMarchPass(this.device);
    this.sdfRayMarchPasses.add(pass);
    return pass;
  }

  async createPhysicalDepthOfFieldPass(options = {}) {
    if (!this.device) throw new Error("Initialize GGE before creating a physical depth-of-field pass.");
    if (this.disposed) throw new Error("Cannot create a depth-of-field pass on a disposed GGE Engine.");
    const { PhysicalDepthOfFieldPass } = await import("../graphics/Optics/PhysicalDepthOfFieldPass.js");
    if (this.disposed) throw new Error("Cannot create a depth-of-field pass on a disposed GGE Engine.");
    const pass = new PhysicalDepthOfFieldPass(this.device, options);
    this.physicalDepthOfFieldPasses.add(pass);
    return pass;
  }

  async createAiryDiffractionPass(options = {}) {
    if (!this.device) throw new Error("Initialize GGE before creating an Airy diffraction pass.");
    if (this.disposed) throw new Error("Cannot create an Airy diffraction pass on a disposed GGE Engine.");
    const { AiryDiffractionPass } = await import("../graphics/Optics/AiryDiffractionPass.js");
    if (this.disposed) throw new Error("Cannot create an Airy diffraction pass on a disposed GGE Engine.");
    const pass = new AiryDiffractionPass(this.device, options);
    this.airyDiffractionPasses.add(pass);
    return pass;
  }

  async createFroxelLightingInjectionPass(grid) {
    if (!this.device) throw new Error("Initialize GGE before creating a froxel lighting-injection pass.");
    if (this.disposed) throw new Error("Cannot create a froxel lighting-injection pass on a disposed GGE Engine.");
    const { FroxelLightingInjectionPass } = await import("../graphics/Volumetrics/FroxelLightingInjectionPass.js");
    if (this.disposed) throw new Error("Cannot create a froxel lighting-injection pass on a disposed GGE Engine.");
    const pass = new FroxelLightingInjectionPass(this.device, grid);
    this.froxelLightingInjectionPasses.add(pass);
    return pass;
  }

  setHDRExposure(exposure) {
    const validated = createHDRPipelineConfig({ ...this.hdrOptions, exposure });
    this.hdrOptions = validated;
    this.hdrPipeline?.setExposure(validated.exposure);
    return validated.exposure;
  }

  setScene(scene, camera) {
    if (!scene?.isScene || !camera?.isCamera) throw new TypeError("setScene expects a Three.js Scene and Camera.");
    this.scene = scene;
    this.camera = camera;
    this.#rebuildHDRPipeline();
  }

  syncSceneGeometry() {
    if (!this.scene?.isScene) throw new Error("The GGE Engine has no active scene.");
    let hasRenderableMeshes = false;
    this.scene.traverse(object => {
      if (!hasRenderableMeshes && object.isMesh && object.geometry &&
          object.visible && !object.userData?.ggeEnvironment) {
        hasRenderableMeshes = true;
      }
    });
    const alreadyConfigured = this.hdrPipeline?.contactAOEnabled === hasRenderableMeshes;
    this.scene.userData.ggeContactAOEnabled = hasRenderableMeshes;
    if (!alreadyConfigured && this.renderer) this.#rebuildHDRPipeline();
    return hasRenderableMeshes;
  }

  notifySceneGeometryAdded() {
    if (!this.scene?.isScene) throw new Error("The GGE Engine has no active scene.");
    const alreadyEnabled = this.hdrPipeline?.contactAOEnabled === true;
    this.scene.userData.ggeContactAOEnabled = true;
    if (!alreadyEnabled && this.renderer) this.#rebuildHDRPipeline();
    return !alreadyEnabled;
  }

  notifySceneGeometryRemoved() {
    return this.syncSceneGeometry();
  }

  setControls(controls) {
    this.controls?.dispose?.();
    this.controls = controls;
    return controls;
  }

  async installGraphicsPlugin(plugin) {
    if (!this.initialized || this.disposed) {
      throw new Error("Initialize the GGE Engine before installing runtime graphics plugins.");
    }
    return this.plugins.install(plugin, {
      engine: this,
      device: this.device,
      renderer: this.renderer,
      resources: this.resources,
      graph: this.renderGraph
    });
  }

  _handleResize() {
    if (!this.renderer || !this.viewport) return;
    const rect = this.viewport.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const headingHeight = this.viewport.querySelector(".viewport-heading")?.getBoundingClientRect().height || 0;
    const height = Math.max(1, Math.floor(rect.height - headingHeight));
    const pixelRatio = getNativePixelRatio();
    const currentPixelRatio = typeof this.renderer.getPixelRatio === "function"
      ? this.renderer.getPixelRatio()
      : (this.rendererPixelRatio ?? 0);
    const pixelRatioChanged = Math.abs(currentPixelRatio - pixelRatio) > 1e-4;
    const sizeChanged = this.viewportWidth !== width || this.viewportHeight !== height;
    if (pixelRatioChanged) this.renderer.setPixelRatio(pixelRatio);
    this.rendererPixelRatio = pixelRatio;
    if (sizeChanged || pixelRatioChanged) this.renderer.setSize(width, height, false);
    this.viewportWidth = width;
    this.viewportHeight = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    // Most HDR nodes derive their target size from the live renderer. Rebuild
    // only when an explicitly enabled camera-space optical kernel captured
    // viewport dimensions at construction time.
    const optics = this.hdrOptions.optics;
    const requiresSizedKernel = optics?.dof?.enabled || optics?.airy?.enabled || optics?.lensSystem?.enabled;
    if (sizeChanged && requiresSizedKernel && this.hdrPipeline) this.#rebuildHDRPipeline();
  }

  start() {
    if (!this.initialized) throw new Error("Initialize GGE before starting its frame loop.");
    if (this.disposed) throw new Error("Cannot start a disposed GGE Engine.");
    if (this.running) return;
    this.running = true;
    this.lastFrameTime = performance.now();
    this.frameHandle = requestAnimationFrame(this._frame);
    this.onStatus("WEBGPU REAL-TIME RENDERING");
  }

  _frame(now) {
    if (!this.running || this.disposed) return;
    const rawDelta = Math.max(0, (now - this.lastFrameTime) / 1000);
    const deltaTime = Math.min(rawDelta, MAX_DELTA_SECONDS);
    this.lastFrameTime = now;
    this.frameNumber += 1;
    const context = {
      engine: this, world: this.world, scene: this.scene, camera: this.camera,
      renderer: this.renderer, hdrPipeline: this.hdrPipeline,
      device: this.device, deltaTime, time: now / 1000, frame: this.frameNumber
    };
    try {
      this.renderer.info.reset();
      this.systems.update(this.world, deltaTime, now / 1000);
      this.plugins.update(context, deltaTime, now / 1000);
      this.controls?.update?.(deltaTime);
      this.renderGraph.execute(context);
      if (this.onFrame) {
        this.onFrame({
          frame: this.frameNumber, deltaTime,
          fps: rawDelta > 0 ? 1 / rawDelta : 0,
          drawCalls: this.renderer.info.render.calls,
          triangles: this.renderer.info.render.triangles,
          backend: "webgpu"
        });
      }
    } catch (error) {
      this.running = false;
      this.onStatus("FRAME EXECUTION ERROR", "error");
      this.onError(error);
      return;
    }
    this.frameHandle = requestAnimationFrame(this._frame);
  }

  stop() {
    this.running = false;
    if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
    this.frameHandle = 0;
  }

  dispose() {
    if (this.disposePromise) return this.disposePromise;
    const operation = this.#disposeInternal();
    this.disposePromise = operation;
    operation.catch(() => {});
    return operation;
  }

  async #disposeInternal() {
    if (this.initializePromise) {
      this.disposed = true;
      try { await this.initializePromise; }
      catch { /* initialization rollback owns partial resources */ }
      if (!this.initialized) return;
    }
    if (this.disposed && !this.initialized) return;

    const errors = [];
    const cleanup = (label, action) => {
      try { action(); }
      catch (error) { errors.push(new Error(`GGE cleanup failed: ${label}`, { cause: error })); }
    };
    const cleanupAsync = async (label, action) => {
      try { await action(); }
      catch (error) { errors.push(new Error(`GGE cleanup failed: ${label}`, { cause: error })); }
    };
    const cleanupSet = (label, resources) => {
      for (const resource of resources) cleanup(label, () => resource?.dispose?.());
      resources.clear();
    };

    this.disposed = true;
    cleanup("stop frame loop", () => this.stop());
    cleanup("disconnect resize observer", () => this.resizeObserver?.disconnect());
    this.resizeObserver = null;
    cleanup("dispose camera controls", () => this.controls?.dispose?.());
    this.controls = null;

    await cleanupAsync("graphics plugins", () => this.plugins.dispose({
      engine: this,
      device: this.device,
      renderer: this.renderer,
      resources: this.resources,
      graph: this.renderGraph
    }));
    cleanup("HDR pipeline", () => this.hdrPipeline?.dispose());
    this.hdrPipeline = null;

    cleanupSet("DDGI update pass", this.ddgiUpdatePasses);
    cleanupSet("ReSTIR reservoir pass", this.restirReservoirPasses);
    cleanupSet("ReSTIR direct candidate pass", this.restirDirectCandidatePasses);
    cleanupSet("ReSTIR temporal/spatial pass", this.restirTemporalSpatialPasses);
    cleanupSet("ReSTIR DI pipeline", this.restirDIPipelines);
    cleanupSet("froxel volume pass", this.froxelVolumePasses);
    cleanupSet("froxel pipeline", this.froxelPipelines);
    this.froxelBinding = null;
    cleanupSet("path tracing pipeline", this.pathTracingPipelines);
    this.pathTracingBinding = null;
    cleanupSet("ReSTIR path pipeline", this.restirPathPipelines);
    this.indirectLightingBindings.clear();
    cleanupSet("scene BVH upload", this.sceneBVHUploads);
    cleanupSet("path-tracing material upload", this.pathTracingMaterialUploads);
    cleanupSet("path-tracing texture upload", this.pathTracingTextureUploads);
    cleanupSet("software BVH ray-query pass", this.softwareBVHRayQueryPasses);
    cleanupSet("scene BVH ray-query pass", this.sceneBVHRayQueryPasses);
    cleanupSet("SDF ray-march pass", this.sdfRayMarchPasses);
    cleanupSet("physical depth-of-field pass", this.physicalDepthOfFieldPasses);
    cleanupSet("airy diffraction pass", this.airyDiffractionPasses);
    cleanupSet("froxel lighting injection pass", this.froxelLightingInjectionPasses);
    cleanup("DDGI material bridge", () => this.ddgiMaterialBridge?.dispose());
    this.ddgiMaterialBridge = null;
    cleanup("render graph", () => this.renderGraph?.dispose());
    this.renderGraph = null;
    cleanup("ECS world", () => this.world.dispose());
    cleanup("GPU resource registry", () => this.resources.disposeAll());
    cleanup("WebGPU renderer", () => this.renderer?.dispose());
    cleanup("GPU device", () => this.device?.destroy());
    cleanup("renderer canvas", () => this.renderer?.domElement?.remove());

    this.renderer = null;
    this.device = null;
    this.adapter = null;
    this.capabilities = null;
    this.initialized = false;
    this.running = false;

    if (errors.length) {
      const aggregate = new AggregateError(errors, "GGE Engine disposal encountered one or more resource cleanup failures.");
      try { this.onError(aggregate); } catch {}
      throw aggregate;
    }
  }

}