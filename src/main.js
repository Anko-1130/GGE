import "./styles.css";

const root = document.querySelector("#root");
if (!root) throw new Error("GGE bootstrap failed: #root was not found.");

async function bootEditor() {
  // Keep the entry module small. Editor and graphics modules are fetched as
  // separate chunks after the page shell and styles have been parsed.
  const [
    { createEditor },
    { createWorkspaceStore },
    { connectRealtimeServices },
    { createGraphicsRuntime }
  ] = await Promise.all([
    import("./editor/createEditor.js"),
    import("./app/WorkspaceStore.js"),
    import("./app/api.js"),
    import("./graphics/runtime/createGraphicsRuntime.js")
  ]);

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
    onFrame: (backend, stats) => editor.onFrame(backend, stats),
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
}

void bootEditor().catch(error => {
  root.textContent = "GGE could not start: " + (error instanceof Error ? error.message : String(error));
});
