export function createEditor(root) {
  root.innerHTML = `
    <main class="app-shell">
      <header class="topbar">
        <a class="wordmark" href="/" aria-label="Aether Engine home">
          <span class="wordmark__mark">A</span>
          <span class="wordmark__copy"><strong>AETHER ENGINE</strong><small>GRAPHICS GAME ENGINE</small></span>
        </a>
        <div class="topbar__right">
          <span class="status-dot" id="engine-status-dot"></span>
          <span class="status-label" id="engine-status">INITIALIZING</span>
          <span class="version-label">GGE / 0.1.0</span>
        </div>
      </header>
      <section class="viewport" id="viewport" aria-label="3D viewport">
        <div class="viewport-hud">
          <span class="eyebrow">REAL-TIME GRAPHICS / WEBGPU</span>
          <span class="viewport-title">AETHER RENDERING LAB</span>
          <span class="viewport-subtitle" id="adapter-label">DETECTING GPU ADAPTER</span>
        </div>
        <div class="metrics">
          <span class="metric">FPS<strong id="metric-fps">--</strong></span>
          <span class="metric">DRAW<strong id="metric-draws">--</strong></span>
          <span class="metric">TRI<strong id="metric-triangles">--</strong></span>
        </div>
        <pre class="error-panel" id="engine-error" hidden></pre>
      </section>
      <footer class="bottombar">
        <span>GGE / GRAPHICS GAME ENGINE</span>
        <span class="bottombar__right" id="gpu-label">STRICT WEBGPU PIPELINE</span>
      </footer>
    </main>`;

  const viewport = root.querySelector("#viewport");
  const status = root.querySelector("#engine-status");
  const statusDot = root.querySelector("#engine-status-dot");
  const errorPanel = root.querySelector("#engine-error");
  const adapterLabel = root.querySelector("#adapter-label");
  const gpuLabel = root.querySelector("#gpu-label");
  const fps = root.querySelector("#metric-fps");
  const draws = root.querySelector("#metric-draws");
  const triangles = root.querySelector("#metric-triangles");

  return {
    viewport,
    setStatus(message, state = "busy") {
      status.textContent = message;
      statusDot.dataset.state = state === "error" ? "error" : state === "ready" || message.includes("READY") || message.includes("RENDERING") ? "ready" : "busy";
    },
    showError(error) {
      errorPanel.hidden = false;
      errorPanel.textContent = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      gpuLabel.textContent = "GPU INITIALIZATION ERROR";
    },
    setCapabilities(capabilities, computeValidation = null, clusteredValidation = null, shaderValidation = null) {
      const info = capabilities.adapterInfo;
      const adapterName = info?.description || info?.device || "WEBGPU ADAPTER ACTIVE";
      const gpuComputeStatus = computeValidation?.passed && clusteredValidation?.passed && shaderValidation?.passed ? "GPU CULL + LIGHT BIN + SH9 GI + WGSL VERIFIED" : computeValidation?.passed ? "GPU CULL VERIFIED" : "";
      adapterLabel.textContent = gpuComputeStatus ? `${adapterName} / ${gpuComputeStatus}` : adapterName;
      const shaderStats = shaderValidation?.passed ? ` / WGSL ${shaderValidation.shaderCount} / PIPELINES ${shaderValidation.computePipelineCount}` : "";
      gpuLabel.textContent = `WEBGPU / THREE r${capabilities.threeRevision} / ${capabilities.canvasFormat}${shaderStats}`;
    },
    updateMetrics(frame) {
      fps.textContent = String(Math.round(frame.fps));
      draws.textContent = String(frame.drawCalls);
      triangles.textContent = frame.triangles.toLocaleString("en-US");
    }
  };
}