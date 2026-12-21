import { Color, PerspectiveCamera, Scene } from "three";
import { World } from "./ECS/World.js";
import { SystemScheduler } from "./ECS/SystemScheduler.js";
import { GraphicsPluginRegistry } from "./GraphicsPluginRegistry.js";
import { createStrictWebGLRenderer } from "./Renderer/StrictWebGLRenderer.js";
import { getNativePixelRatio } from "./Renderer/NativePixelRatio.js";
import { WebGLHDRPipeline } from "../graphics/WebGL/WebGLHDRPipeline.js";

const MAX_DELTA_SECONDS = 0.1;

/**
 * A standalone WebGL 2 runtime.
 *
 * This deliberately does not inherit from or route through Engine: the latter
 * owns WebGPU GPUDevice resources, WGSL compute passes and a WebGPU RenderGraph.
 * Both runtimes share high-level ECS and plugin contracts, while rendering,
 * resources, shaders and frame scheduling remain backend-native.
 */
export class WebGLEngine {
  constructor({
    viewport,
    onStatus = () => {},
    onError = () => {},
    onFrame = null,
    hdrOptions = {}
  } = {}) {
    if (!viewport) throw new TypeError("WebGLEngine requires a viewport element.");
    this.viewport = viewport;
    this.onStatus = onStatus;
    this.onError = onError;
    this.onFrame = typeof onFrame === "function" ? onFrame : null;
    this.hdrOptions = { ...hdrOptions };
    this.world = new World();
    this.systems = new SystemScheduler();
    this.plugins = new GraphicsPluginRegistry();
    this.backend = null;
    this.renderer = null;
    this.capabilities = null;
    this.hdrPipeline = null;
    this.scene = new Scene();
    this.scene.background = new Color("#080b11");
    this.camera = new PerspectiveCamera(55, 1, 0.05, 1200);
    this.controls = null;
    this.sceneUpdate = null;
    this.resizeObserver = null;
    this.frameHandle = 0;
    this.lastFrameTime = 0;
    this.frameNumber = 0;
    this.viewportWidth = 0;
    this.viewportHeight = 0;
    this.rendererPixelRatio = 0;
    this.initialized = false;
    this.initializePromise = null;
    this.running = false;
    this.disposed = false;
    this._frame = this._frame.bind(this);
    this._handleResize = this._handleResize.bind(this);
  }

  initialize() {
    if (this.initialized) return Promise.resolve(this);
    if (this.disposed) return Promise.reject(new Error("A disposed WebGLEngine cannot be initialized."));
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
    if (this.disposed) throw new Error("A disposed WebGLEngine cannot be initialized.");
    this.onStatus("ACQUIRING WEBGL2 CONTEXT");
    let backend = null;
    let pipeline = null;
    try {
      backend = createStrictWebGLRenderer({
        powerPreference: "high-performance",
        antialias: true,
        onContextLost: () => {
          this.running = false;
          if (this.frameHandle) cancelAnimationFrame(this.frameHandle);
          this.frameHandle = 0;
          this.onStatus("WEBGL CONTEXT LOST", "error");
          this.onError(new Error("GGE WebGL 2 context was lost."));
        },
        onContextRestored: () => {
          // Context restoration invalidates all GPU resources. Rebuild is an
          // explicit lifecycle transition; never keep rendering stale targets.
          this.running = false;
          this.onStatus("WEBGL CONTEXT RESTORED — REINITIALIZATION REQUIRED", "error");
          this.onError(new Error("WebGL context restored; backend resources require reinitialization."));
        }
      });
      this.backend = backend;
      this.renderer = backend.renderer;
      this.capabilities = backend.capabilities;
      this.renderer.domElement.className = "viewport__canvas";
      this.renderer.domElement.setAttribute("aria-label", "Graphics Game Engine WebGL scene viewport");
      this.viewport.append(this.renderer.domElement);

      pipeline = new WebGLHDRPipeline(this.renderer, this.hdrOptions);
      this.hdrPipeline = pipeline;
      const pluginContext = {
        engine: this,
        renderer: this.renderer,
        capabilities: this.capabilities,
        hdrPipeline: this.hdrPipeline,
        backend: this.backend,
        backendApi: "webgl2"
      };
      await this.plugins.initialize(pluginContext);
      if (this.disposed) throw new Error("WebGLEngine was disposed during plugin initialization.");
      this.resizeObserver = new ResizeObserver(this._handleResize);
      this.resizeObserver.observe(this.viewport);
      this._handleResize();
      this.initialized = true;
      this.onStatus("WEBGL2 INITIALIZED");
      return this;
    } catch (error) {
      try {
        await this.plugins.dispose({
          engine: this,
          renderer: this.renderer,
          capabilities: this.capabilities,
          hdrPipeline: this.hdrPipeline,
          backend: this.backend,
          backendApi: "webgl2"
        });
      } catch (disposeError) {
        this.onError(disposeError);
      }
      pipeline?.dispose();
      backend?.dispose();
      this.viewport.querySelector(".viewport__canvas")?.remove();
      this.hdrPipeline = null;
      this.renderer = null;
      this.backend = null;
      this.capabilities = null;
      this.resizeObserver?.disconnect();
      this.resizeObserver = null;
      this.controls?.dispose?.();
      this.controls = null;
      this.world.dispose();
      this.disposed = true;
      this.onStatus("WEBGL2 INITIALIZATION FAILED", "error");
      throw error;
    }
  }

  _handleResize() {
    if (!this.renderer || !this.viewport) return;
    const rect = this.viewport.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const headerHeight =
      this.viewport.querySelector(".viewport-heading")?.getBoundingClientRect().height || 0;
    const height = Math.max(1, Math.floor(rect.height - headerHeight));
    // Preserve native device resolution, but do not reset the drawing buffer
    // or recreate HDR targets for duplicate ResizeObserver notifications.
    const pixelRatio = getNativePixelRatio();
    const currentPixelRatio = typeof this.renderer.getPixelRatio === "function"
      ? this.renderer.getPixelRatio()
      : (this.rendererPixelRatio ?? 0);
    const pixelRatioChanged = Math.abs(currentPixelRatio - pixelRatio) > 1e-4;
    const sizeChanged = this.viewportWidth !== width || this.viewportHeight !== height;
    if (pixelRatioChanged) this.renderer.setPixelRatio(pixelRatio);
    this.rendererPixelRatio = pixelRatio;
    if (sizeChanged || pixelRatioChanged) {
      this.renderer.setSize(width, height, false);
      this.hdrPipeline?.resize(
        Math.max(1, this.renderer.domElement.width),
        Math.max(1, this.renderer.domElement.height)
      );
    }
    this.viewportWidth = width;
    this.viewportHeight = height;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if ((sizeChanged || pixelRatioChanged) && this.onFrame) this.onFrame({ resized: true, width, height });
  }

  setScene(scene, camera, { update = null } = {}) {
    if (!scene?.isScene || !camera?.isCamera) {
      throw new TypeError("WebGLEngine.setScene expects a Three.js Scene and Camera.");
    }
    if (update !== null && typeof update !== "function") {
      throw new TypeError("WebGL scene update must be a function or null.");
    }
    this.scene = scene;
    this.camera = camera;
    this.sceneUpdate = update;
    this._handleResize();
    return this.scene;
  }

  setControls(controls) {
    this.controls?.dispose?.();
    this.controls = controls;
    return controls;
  }

  setHDRExposure(exposure) {
    if (!this.hdrPipeline) throw new Error("Initialize WebGLEngine before setting HDR exposure.");
    this.hdrPipeline.setExposure(exposure);
    return exposure;
  }

  start() {
    if (!this.initialized) throw new Error("Initialize WebGLEngine before starting its frame loop.");
    if (this.disposed) throw new Error("Cannot start a disposed WebGLEngine.");
    if (this.running) return;
    this.running = true;
    this.lastFrameTime = performance.now();
    this.frameHandle = requestAnimationFrame(this._frame);
    this.onStatus("WEBGL2 REAL-TIME RENDERING");
  }

  _frame(now) {
    if (!this.running || this.disposed) return;
    const rawDelta = Math.max(0, (now - this.lastFrameTime) / 1000);
    const deltaTime = Math.min(rawDelta, MAX_DELTA_SECONDS);
    this.lastFrameTime = now;
    this.frameNumber += 1;
    const elapsedTime = now / 1000;
    const context = {
      engine: this,
      world: this.world,
      scene: this.scene,
      camera: this.camera,
      renderer: this.renderer,
      hdrPipeline: this.hdrPipeline,
      capabilities: this.capabilities,
      backend: this.backend,
      backendApi: "webgl2",
      deltaTime,
      time: elapsedTime,
      frame: this.frameNumber
    };
    const firstFrameGL = this.frameNumber === 1 ? this.renderer.getContext() : null;
    if (firstFrameGL) {
      // Drain initialization noise before attributing GL errors to frame 1.
      for (let index = 0; index < 16; index += 1) {
        if (firstFrameGL.getError() === firstFrameGL.NO_ERROR) break;
      }
    }

    try {
      const stageErrors = [];
      const checkStage = (stage) => {
        if (!firstFrameGL) return;
        const errors = [];
        for (let index = 0; index < 16; index += 1) {
          const code = firstFrameGL.getError();
          if (code === firstFrameGL.NO_ERROR) break;
          errors.push("0x" + Number(code).toString(16));
        }
        if (errors.length) stageErrors.push({ stage, errors });
      };
      this.renderer.info.reset();
      this.systems.update(this.world, deltaTime, elapsedTime);
      checkStage("ECS systems");
      this.plugins.update(context, deltaTime, elapsedTime);
      checkStage("graphics plugins");
      this.controls?.update?.(deltaTime);
      checkStage("camera controls");
      this.sceneUpdate?.(deltaTime, elapsedTime, context);
      checkStage("scene update");
      this.hdrPipeline.render(
        this.scene,
        this.camera,
        stage => checkStage(stage)
      );
      checkStage("HDR pipeline completion");
      const frameStats = {
        frame: this.frameNumber,
        deltaTime,
        fps: rawDelta > 0 ? 1 / rawDelta : 0,
        drawCalls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        backend: "webgl2",
        width: this.renderer.domElement.width,
        height: this.renderer.domElement.height
      };
      if (stageErrors.length) {
        const detail = stageErrors.map(item =>
          item.stage + ": " + item.errors.join(", ")
        ).join("; ");
        throw new Error("GGE WebGL2 first-frame GL error at " + detail + ".");
      }
      if (firstFrameGL) {
        const framebufferStatus = firstFrameGL.checkFramebufferStatus(firstFrameGL.FRAMEBUFFER);
        if (framebufferStatus !== firstFrameGL.FRAMEBUFFER_COMPLETE) {
          throw new Error("GGE WebGL2 output framebuffer is incomplete (status 0x" + Number(framebufferStatus).toString(16) + ").");
        }
        if (frameStats.drawCalls === 0) {
          throw new Error("GGE WebGL2 completed its first frame without issuing any draw calls.");
        }
      }
      if (this.onFrame) this.onFrame(frameStats);
    } catch (error) {
      this.running = false;
      this.onStatus("WEBGL FRAME EXECUTION ERROR", "error");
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

  async dispose() {
    if (this.initializePromise) {
      this.disposed = true;
      try { await this.initializePromise; } catch { /* initialization rollback owns partial resources */ }
      if (!this.initialized) return;
    }
    if (this.disposed && !this.initialized) return;
    this.stop();
    this.disposed = true;
    this.resizeObserver?.disconnect();
    this.controls?.dispose?.();
    try {
      await this.plugins.dispose({
        engine: this,
        renderer: this.renderer,
        capabilities: this.capabilities,
        hdrPipeline: this.hdrPipeline,
        backend: this.backend,
        backendApi: "webgl2"
      });
    } catch (error) {
      this.onError(error);
    }
    this.hdrPipeline?.dispose();
    this.hdrPipeline = null;
    this.world.dispose();
    this.backend?.dispose();
    this.backend = null;
    this.renderer = null;
    this.capabilities = null;
    this.viewport.querySelector(".viewport__canvas")?.remove();
    this.initialized = false;
  }
}
