import "./styles.css";
import { createEditor } from "./editor/createEditor.js";

const root = document.querySelector("#root");
if (!root) throw new Error("GGE bootstrap failed: #root was not found.");

const editor = createEditor(root);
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
    onError: error => editor.log(error, "error"),
    onFrame: editor.updateMetrics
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
    onError: error => editor.log(error, "error"),
    onFrame: editor.updateMetrics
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

    editor.attachEngine(candidate, showcase.scene);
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
  let webgpuError = null;
  if (globalThis.navigator?.gpu) {
    try {
      await bootWebGPU();
      return;
    } catch (error) {
      webgpuError = error;
      reportBootError(new Error("WebGPU backend initialization failed; selecting the independent WebGL 2 backend. " + (error?.message || error)));
    }
  } else {
    editor.log("WebGPU API is unavailable; selecting the independent WebGL 2 backend.");
  }

  try {
    await bootWebGL();
    if (webgpuError) {
      editor.log("WebGL 2 initialized as its own renderer backend; no WebGPU renderer or resources were translated.");
    }
  } catch (error) {
    editor.showError(error);
  }
}

window.addEventListener("pagehide", () => {
  activeShowcase?.dispose();
  void activeEngine?.dispose();
}, { once: true });

void boot();
