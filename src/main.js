import "./styles.css";
import { createWorkspaceStore } from "./app/WorkspaceStore.js";
import { connectRealtimeServices } from "./app/api.js";
import { createEditor } from "./editor/createEditor.js";
import {
  detectGraphicsBackends,
  formatGraphicsBackendReport
} from "./core/Renderer/GraphicsBackendDetection.js";

const root = document.querySelector("#root");
if (!root) throw new Error("GGE bootstrap failed: #root was not found.");

const workspaceStore = createWorkspaceStore();
const editor = createEditor(root, { workspaceStore });
const disconnectRealtime = connectRealtimeServices(workspaceStore, {
  onError: error => editor.log("Application API: " + error.message, "warn")
});
let activeEngine = null;
let activeShowcase = null;

function reportBootError(error) {
  const message = error instanceof Error ? error.message : String(error);
  editor.log(message, "error");
}

async function bootWebGPU() {
  editor.setBackend("WEBGPU");
  const [
    { Engine },
    { createShowcaseScene },
    { VisibilityCullingPlugin },
    { ClusteredLightingValidationPlugin },
    { ShaderValidationPlugin },
    { AtmosphereValidationPlugin }
  ] = await Promise.all([
    import("./core/Engine.js"),
    import("./graphics/createShowcaseScene.js"),
    import("./graphics/WebGPU/VisibilityCullingPlugin.js"),
    import("./graphics/WebGPU/ClusteredLightingValidationPlugin.js"),
    import("./graphics/WebGPU/ShaderValidationPlugin.js"),
    import("./graphics/Environment/AtmosphereValidationPlugin.js")
  ]);

  const candidate = new Engine({
    viewport: editor.viewport,
    onStatus: editor.setStatus,
    onError: error => editor.log(error, "error")
  });
  let showcase = null;

  candidate.plugins.register(new VisibilityCullingPlugin());
  candidate.plugins.register(new ClusteredLightingValidationPlugin());
  candidate.plugins.register(new ShaderValidationPlugin());
  candidate.plugins.register(new AtmosphereValidationPlugin());

  try {
    editor.setStatus("INITIALIZING WEBGPU");
    await candidate.initialize();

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

    editor.attachEngine(candidate, showcase.scene);
    editor.setCapabilities(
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
  editor.setBackend("WEBGL2");
  const [{ WebGLEngine }, { createWebGLShowcaseScene }] = await Promise.all([
    import("./core/WebGLEngine.js"),
    import("./graphics/WebGL/createWebGLShowcaseScene.js")
  ]);
  const candidate = new WebGLEngine({
    viewport: editor.viewport,
    onStatus: editor.setStatus,
    onError: error => editor.log(error, "error")
  });
  let showcase = null;

  try {
    editor.setStatus("INITIALIZING WEBGL 2");
    await candidate.initialize();
    showcase = await createWebGLShowcaseScene(candidate.renderer, null, {
      atmosphere: true
    });
    candidate.setScene(showcase.scene, showcase.camera, {
      update: (deltaTime, elapsedTime) => showcase.update(deltaTime, elapsedTime)
    });
    candidate.setControls(showcase.controlsFactory(candidate.renderer.domElement));

    editor.attachEngine(candidate, showcase.scene, {
      update: (deltaTime, elapsedTime) => showcase.update(deltaTime, elapsedTime)
    });
    editor.setCapabilities(candidate.capabilities);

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
    editor.showError(new Error("Graphics API detection failed: " + (error?.message || error)));
    return;
  }
  editor.log(formatGraphicsBackendReport(report));

  let webgpuError = null;
  if (report.webgpu.adapterAvailable) {
    try {
      await bootWebGPU();
      return;
    } catch (error) {
      webgpuError = error;
      reportBootError(new Error("WebGPU adapter was detected, but GGE initialization failed. Checking the independent WebGL 2 backend. " + (error?.message || error)));
    }
  }

  if (report.webgl2.engineCompatible) {
    try {
      await bootWebGL();
      if (webgpuError) {
        editor.log("WebGL 2 initialized independently after WebGPU initialization failed.");
      }
      return;
    } catch (error) {
      editor.showError(new Error("WebGL 2 was detected, but GGE initialization failed: " + (error?.message || error)));
      return;
    }
  }

  if (report.webgl1.available) {
    editor.setBackend("WEBGL1");
    const webgl2Detail = report.webgl2.available
      ? `WebGL 2 capability check: ${report.webgl2.reason || "incompatible"}; RGBA16F supported sample counts: [${report.webgl2.rgba16fSampleCounts.join(",")}]; context MAX_SAMPLES: ${report.webgl2.maxSamples}.`
      : `WebGL 2 context creation: ${report.webgl2.reason}.`;
    editor.showError(new Error(
      "This device supports WebGL 1, but not the WebGL 2 HDR capabilities required by the current GGE renderer. " +
      webgl2Detail + " " +
      "GGE will not mislabel a WebGL 1 context as WebGL 2 or silently lower the graphics pipeline."
    ));
    return;
  }

  editor.setBackend("UNSUPPORTED");
  editor.showError(new Error(
    "No compatible GGE graphics backend was found. WebGPU adapter: " +
    report.webgpu.reason + "; WebGL 2: " + report.webgl2.reason +
    "; WebGL 1: " + report.webgl1.reason
  ));
}

window.addEventListener("pagehide", () => {
  disconnectRealtime();
  activeShowcase?.dispose();
  void activeEngine?.dispose();
}, { once: true });

void boot();
