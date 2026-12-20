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
  onAttachEngine = () => {},
  onCapabilities = () => {}
}) {
  let activeEngine = null;
  let activeShowcase = null;
  let disposed = false;
  let startPromise = null;

  function reportBootError(error) {
    const message = error instanceof Error ? error.message : String(error);
    onLog(message, "error");
  }

  async function bootWebGPU() {
    onBackend("WEBGPU");
    const [
      { Engine },
      { createShowcaseScene },
      { VisibilityCullingPlugin },
      { ClusteredLightingValidationPlugin },
      { ShaderValidationPlugin },
      { AtmosphereValidationPlugin }
    ] = await Promise.all([
      import("../../core/Engine.js"),
      import("../createShowcaseScene.js"),
      import("../../core/Renderer/WebGPU/VisibilityCullingPlugin.js"),
      import("../../core/Renderer/WebGPU/ClusteredLightingValidationPlugin.js"),
      import("../../core/Renderer/WebGPU/ShaderValidationPlugin.js"),
      import("../Environment/AtmosphereValidationPlugin.js")
    ]);

    const candidate = new Engine({
      viewport,
      onStatus,
      onError: error => onLog(error, "error")
    });
    let showcase = null;

    candidate.plugins.register(new VisibilityCullingPlugin());
    candidate.plugins.register(new ClusteredLightingValidationPlugin());
    candidate.plugins.register(new ShaderValidationPlugin());
    candidate.plugins.register(new AtmosphereValidationPlugin());

    try {
      onStatus("INITIALIZING WEBGPU");
      await candidate.initialize();
      if (disposed) {
        await candidate.dispose();
        return false;
      }

      showcase = createShowcaseScene(candidate.renderer, candidate.atmosphereBackgroundTexture);
      candidate.setScene(showcase.scene, showcase.camera);
      candidate.atmosphereLighting = showcase.lighting;
      candidate.atmosphereRefreshEnvironment = showcase.refreshEnvironment;
      candidate.updateAtmosphereLighting?.();
      candidate.setControls(showcase.controlsFactory(candidate.renderer.domElement));
      candidate.systems.add({
        name: "optical-crystal-showcase",
        phase: "animation",
        update: (_world, deltaTime, elapsedTime) => showcase.update(deltaTime, elapsedTime)
      });

      onAttachEngine(candidate, showcase.scene);
      onCapabilities(
        candidate.capabilities,
        candidate.gpuComputeValidation,
        candidate.clusteredLightingValidation,
        candidate.shaderValidation
      );
      activeEngine = candidate;
      activeShowcase = showcase;
      candidate.start();
      return true;
    } catch (error) {
      showcase?.dispose();
      await candidate.dispose().catch(disposeError => reportBootError(disposeError));
      throw error;
    }
  }

  async function bootWebGL() {
    onBackend("WEBGL2");
    const [{ WebGLEngine }, { createWebGLShowcaseScene }] = await Promise.all([
      import("../../core/WebGLEngine.js"),
      import("../WebGL/createWebGLShowcaseScene.js")
    ]);
    const candidate = new WebGLEngine({
      viewport,
      onStatus,
      onError: error => onLog(error, "error")
    });
    let showcase = null;

    try {
      onStatus("INITIALIZING WEBGL 2");
      await candidate.initialize();
      if (disposed) {
        await candidate.dispose();
        return false;
      }
      showcase = await createWebGLShowcaseScene(candidate.renderer, null, { atmosphere: true });
      candidate.setScene(showcase.scene, showcase.camera, {
        update: (deltaTime, elapsedTime) => showcase.update(deltaTime, elapsedTime)
      });
      candidate.setControls(showcase.controlsFactory(candidate.renderer.domElement));
      onAttachEngine(candidate, showcase.scene, {
        update: (deltaTime, elapsedTime) => showcase.update(deltaTime, elapsedTime)
      });
      onCapabilities(candidate.capabilities);
      activeEngine = candidate;
      activeShowcase = showcase;
      candidate.start();
      return true;
    } catch (error) {
      showcase?.dispose();
      await candidate.dispose().catch(disposeError => reportBootError(disposeError));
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
    activeShowcase?.dispose();
    activeShowcase = null;
    const engine = activeEngine;
    activeEngine = null;
    await engine?.dispose();
  }

  return Object.freeze({ start, dispose });
}
