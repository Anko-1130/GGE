import {
  detectGraphicsBackends,
  formatGraphicsBackendReport
} from "../../core/Renderer/GraphicsBackendDetection.js";

export function createGraphicsRuntime({
  viewport,
  onBackend = () => {},
  onStatus = () => {},
  onLog = () => {},
  onError = () => {},
  onFrame = () => {},
  onAttachEngine = () => {},
  onCapabilities = () => {}
}) {
  let activeEngine = null;
  let disposed = false;
  let startPromise = null;

  function reportBootError(error) {
    const message = error instanceof Error ? error.message : String(error);
    onLog(message, "error");
  }

  async function bootWebGPU() {
    onBackend("WEBGPU");
    const [{ Engine }, { createDefaultEditorScene }] = await Promise.all([
      import("../../core/Engine.js"),
      import("../createDefaultEditorScene.js")
    ]);
    if (disposed) return false;

    const initial = createDefaultEditorScene();
    const candidate = new Engine({
      viewport,
      onStatus,
      onFrame: stats => onFrame("WEBGPU", stats),
      onError: error => { onLog(error, "error"); onError(error); }
    });
    // Supply the scene before initialize() builds the HDR pipeline so the
    // default render graph and all passes bind to the actual editor document.
    candidate.scene = initial.scene;
    candidate.camera = initial.camera;

    try {
      onStatus("INITIALIZING WEBGPU");
      await candidate.initialize();
      if (disposed) {
        await candidate.dispose();
        return false;
      }
      candidate.setControls(initial.controlsFactory(candidate.renderer.domElement));
      onAttachEngine(candidate, initial.scene, {
        controlsFactory: initial.controlsFactory,
        dispose: initial.dispose
      });
      onCapabilities(candidate.capabilities);
      activeEngine = candidate;
      candidate.start();
      onLog("Default editor scene ready. Graphics showcases are loaded only when requested.");
      return true;
    } catch (error) {
      await candidate.dispose().catch(disposeError => reportBootError(disposeError));
      initial.dispose?.();
      throw error;
    }
  }

  async function bootWebGL() {
    onBackend("WEBGL2");
    const [{ WebGLEngine }, { createDefaultEditorScene }] = await Promise.all([
      import("../../core/WebGLEngine.js"),
      import("../createDefaultEditorScene.js")
    ]);
    if (disposed) return false;

    const initial = createDefaultEditorScene();
    const candidate = new WebGLEngine({
      viewport,
      onStatus,
      onFrame: stats => onFrame("WEBGL2", stats),
      onError: error => { onLog(error, "error"); onError(error); }
    });
    candidate.scene = initial.scene;
    candidate.camera = initial.camera;

    try {
      onStatus("INITIALIZING WEBGL 2");
      await candidate.initialize();
      if (disposed) {
        await candidate.dispose();
        return false;
      }
      candidate.setControls(initial.controlsFactory(candidate.renderer.domElement));
      onAttachEngine(candidate, initial.scene, {
        controlsFactory: initial.controlsFactory,
        dispose: initial.dispose
      });
      onCapabilities(candidate.capabilities);
      activeEngine = candidate;
      candidate.start();
      onLog("Default editor scene ready. WebGL2 rendering is independent of WebGPU.");
      return true;
    } catch (error) {
      await candidate.dispose().catch(disposeError => reportBootError(disposeError));
      initial.dispose?.();
      throw error;
    }
  }

  async function boot() {
    let report;
    try {
      report = await detectGraphicsBackends();
    } catch (error) {
      onError(new Error("Graphics API detection failed: " + (error?.message || error)));
      return;
    }
    if (disposed) return;
    onLog(formatGraphicsBackendReport(report));

    let webgpuError = null;
    if (report.webgpu.adapterAvailable) {
      try {
        if (await bootWebGPU()) return;
        if (disposed) return;
      } catch (error) {
        webgpuError = error;
        reportBootError(new Error(
          "WebGPU adapter was detected, but GGE initialization failed. Checking the independent WebGL 2 backend. "
          + (error?.message || error)
        ));
      }
    }

    if (report.webgl2.engineCompatible) {
      try {
        if (await bootWebGL()) {
          if (webgpuError) onLog("WebGL 2 initialized independently after WebGPU initialization failed.");
          return;
        }
        return;
      } catch (error) {
        onError(new Error("WebGL 2 was detected, but GGE initialization failed: " + (error?.message || error)));
        return;
      }
    }

    if (report.webgl1.available) {
      onBackend("WEBGL1");
      const webgl2Detail = report.webgl2.available
        ? "WebGL 2 capability check: " + (report.webgl2.reason || "incompatible")
          + "; RGBA16F supported sample counts: [" + report.webgl2.rgba16fSampleCounts.join(",")
          + "]; context MAX_SAMPLES: " + report.webgl2.maxSamples + "."
        : "WebGL 2 context creation: " + report.webgl2.reason + ".";
      onError(new Error(
        "This device supports WebGL 1, but not the WebGL 2 HDR capabilities required by the current GGE renderer. "
        + webgl2Detail + " GGE will not mislabel a WebGL 1 context as WebGL 2 or silently lower the graphics pipeline."
      ));
      return;
    }

    onBackend("UNSUPPORTED");
    onError(new Error(
      "No compatible GGE graphics backend was found. WebGPU adapter: "
      + report.webgpu.reason + "; WebGL 2: " + report.webgl2.reason
      + "; WebGL 1: " + report.webgl1.reason
    ));
  }

  function start() {
    if (!startPromise) startPromise = boot();
    return startPromise;
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    const engine = activeEngine;
    activeEngine = null;
    await engine?.dispose();
  }

  return Object.freeze({ start, dispose });
}
