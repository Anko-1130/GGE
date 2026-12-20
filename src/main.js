import "./styles.css";
import { createEditor } from "./editor/createEditor.js";
import { createWorkspaceStore } from "./app/WorkspaceStore.js";
import { connectRealtimeServices } from "./app/api.js";
import { createGraphicsRuntime } from "./graphics/runtime/createGraphicsRuntime.js";

const root = document.querySelector("#root");
if (!root) throw new Error("GGE bootstrap failed: #root was not found.");

const workspaceStore = createWorkspaceStore();
const editor = createEditor(root, { workspaceStore });
const disconnectRealtime = connectRealtimeServices(workspaceStore, {
  onError: error => editor.log("Application API: " + error.message, "warn")
});

const graphicsRuntime = createGraphicsRuntime({
  viewport: editor.viewport,
  onBackend: name => editor.setBackend(name),
  onStatus: (message, state) => editor.setStatus(message, state),
  onLog: (message, level) => editor.log(message, level),
  onError: error => editor.showError(error),
  onAttachEngine: (engine, scene, options) => editor.attachEngine(engine, scene, options),
  onCapabilities: (capabilities, gpuCompute, clusteredLighting, shaderValidation) => {
    editor.setCapabilities(capabilities, gpuCompute, clusteredLighting, shaderValidation);
  }
});

void graphicsRuntime.start();

window.addEventListener("pagehide", () => {
  disconnectRealtime();
  void graphicsRuntime.dispose();
}, { once: true });
