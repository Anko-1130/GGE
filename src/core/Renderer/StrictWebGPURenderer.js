import {
  ACESFilmicToneMapping,
  PCFSoftShadowMap,
  Renderer,
  SRGBColorSpace,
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
  // Prefer the discrete/high-performance adapter, but retry the browser's
  // default selection before declaring WebGPU unavailable. Some mobile and
  // hybrid-GPU browsers expose WebGPU but return null for this preference.
  let adapter = null;
  let preferredAdapterError = null;
  try {
    adapter = await navigator.gpu.requestAdapter({ powerPreference });
  } catch (error) {
    preferredAdapterError = error;
  }
  if (!adapter) {
    try {
      adapter = await navigator.gpu.requestAdapter();
    } catch (error) {
      if (!preferredAdapterError) preferredAdapterError = error;
    }
  }
  if (!adapter) {
    const detail = preferredAdapterError?.message ? ` Browser detail: ${preferredAdapterError.message}` : "";
    throw new Error(`No WebGPU adapter is available to this browser/device. Try a current browser on a WebGPU-supported operating system and GPU.${detail} GGE intentionally does not fall back to WebGL.`);
  }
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

  // Accumulate render statistics across all HDR passes; the engine resets
  // them once per frame rather than once per internal renderer.render call.
  renderer.info.autoReset = false;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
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