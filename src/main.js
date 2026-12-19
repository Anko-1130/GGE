import "./styles.css";
import { Engine } from "./core/Engine.js";
import { createEditor } from "./editor/createEditor.js";
import { createShowcaseScene } from "./graphics/createShowcaseScene.js";
import { AnimationSystem } from "./core/ECS/AnimationSystem.js";
import { VisibilityCullingPlugin } from "./graphics/WebGPU/VisibilityCullingPlugin.js";
import { ClusteredLightingValidationPlugin } from "./graphics/WebGPU/ClusteredLightingValidationPlugin.js";
import { ShaderValidationPlugin } from "./graphics/WebGPU/ShaderValidationPlugin.js";
import { AtmosphereValidationPlugin } from "./graphics/Environment/AtmosphereValidationPlugin.js";

const root = document.querySelector("#root");
if (!root) throw new Error("GGE bootstrap failed: #root was not found.");

const editor = createEditor(root);
let showcase = null;
const engine = new Engine({
  viewport: editor.viewport,
  onStatus: editor.setStatus,
  onError: editor.showError,
  onFrame: editor.updateMetrics
});
engine.plugins.register(new VisibilityCullingPlugin());
engine.plugins.register(new ClusteredLightingValidationPlugin());
engine.plugins.register(new ShaderValidationPlugin());
engine.plugins.register(new AtmosphereValidationPlugin());

async function boot() {
  try {
    editor.setStatus("REQUESTING WEBGPU");
    await engine.initialize();

    showcase = createShowcaseScene(engine.renderer, engine.atmosphereBackgroundTexture);
    engine.setScene(showcase.scene, showcase.camera);
    engine.atmosphereLighting = showcase.lighting;
    engine.atmosphereRefreshEnvironment = showcase.refreshEnvironment;
    engine.updateAtmosphereLighting?.();
    engine.setControls(showcase.controlsFactory(engine.renderer.domElement));
    editor.attachEngine(engine, showcase.scene);

    const entity = engine.world.createEntity("showcase-rotor");
    engine.world.addComponent(entity, { type: "Renderable", object: showcase.animatedObject });
    engine.world.addComponent(entity, { type: "Spin", radiansPerSecond: 0.22 });
    engine.systems.add({
      name: "showcase-animation",
      phase: "animation",
      update: (world, deltaTime) => AnimationSystem.update(world, deltaTime)
    });

    editor.setCapabilities(engine.capabilities, engine.gpuComputeValidation, engine.clusteredLightingValidation, engine.shaderValidation);
    editor.setStatus("WEBGPU READY");
    engine.start();
  } catch (error) {
    console.error("[GGE] Startup failed:", error);
    editor.setStatus("INITIALIZATION FAILED", "error");
    editor.showError(error);
  }
}

window.addEventListener("pagehide", () => {
  showcase?.dispose();
  void engine.dispose();
}, { once: true });
void boot();
