import {
  LinearSRGBColorSpace,
  NoToneMapping,
  PCFSoftShadowMap,
  Renderer,
  StandardNodeLibrary,
  WebGPUBackend
} from "three/webgpu";

const REQUIRED_WEBGPU_FEATURES = Object.freeze([]);

function describeLimits(limits) {
  return {
    maxTextureDimension2D: limits.maxTextureDimension2D,
    maxTextureArrayLayers: limits.maxTextureArrayLayers,
    maxBindGroups: limits.maxBindGroups,
    maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
    maxBufferSize: limits.maxBufferSize,
    maxComputeWorkgroupSizeX: limits.maxComputeWorkgroupSizeX,
    maxComputeInvocationsPerWorkgroup: limits.maxComputeInvocationsPerWorkgroup
  };
}

export async function createStrictWebGPURenderer({
  powerPreference = "high-performance",
  antialias = true,
  requiredFeatures = REQUIRED_WEBGPU_FEATURES,
  onDeviceLost = () => {},
  onGpuError = () => {}
} = {}) {
  if (!globalThis.navigator?.gpu) throw new Error("WebGPU is unavailable. GGE does not fall back to WebGL.");
  const adapter = await navigator.gpu.requestAdapter({ powerPreference });
  if (!adapter) throw new Error("The browser could not provide a WebGPU adapter.");
  const missing = requiredFeatures.filter((feature) => !adapter.features.has(feature));
  if (missing.length) throw new Error(`Required WebGPU features are unavailable: ${missing.join(", ")}`);

  const device = await adapter.requestDevice({
    requiredFeatures: [...requiredFeatures],
    label: "GGE Primary Graphics Device"
  });
  device.lost.then((details) => {
    if (details.reason !== "destroyed") onDeviceLost(details);
  }).catch(onGpuError);
  device.onuncapturederror = (event) => onGpuError(event.error || new Error("Uncaptured WebGPU error."));

  const backend = new WebGPUBackend({ device, alpha: false, antialias, powerPreference });
  const renderer = new Renderer(backend, { alpha: false, antialias });
  renderer.library = new StandardNodeLibrary();
  try {
    await renderer.init();
    if (renderer.backend?.isWebGPUBackend !== true || renderer.backend?.device !== device) {
      throw new Error("GGE rejected a non-WebGPU Three.js backend.");
    }
  } catch (error) {
    renderer.dispose();
    device.destroy();
    throw new Error(`Strict WebGPU renderer initialization failed: ${error.message}`, { cause: error });
  }

  // HDRPipeline owns the final ACES 2 rendering and display-encoding stages.
  // Keep the renderer's default output path linear and disable Three.js tone mapping.
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;

  const capabilities = Object.freeze({
    api: "WebGPU",
    backend: "Three.js WebGPUBackend",
    threeRevision: "187",
    adapterInfo: adapter.info ? {
      vendor: adapter.info.vendor || "unknown",
      architecture: adapter.info.architecture || "unknown",
      device: adapter.info.device || "unknown",
      description: adapter.info.description || ""
    } : null,
    features: [...adapter.features].sort(),
    deviceFeatures: [...device.features].sort(),
    limits: describeLimits(device.limits),
    canvasFormat: navigator.gpu.getPreferredCanvasFormat()
  });
  return { adapter, device, renderer, capabilities };
}