export function createAdapterProfile(adapter, device) {
  if (!adapter || !device) throw new TypeError("Adapter profile requires both GPUAdapter and GPUDevice.");

  const limits = device.limits;
  const features = [...adapter.features].sort();
  const deviceFeatures = [...device.features].sort();

  return Object.freeze({
    api: "WebGPU",
    vendor: adapter.info?.vendor || "unknown",
    architecture: adapter.info?.architecture || "unknown",
    device: adapter.info?.device || "unknown",
    description: adapter.info?.description || "",
    features: Object.freeze(features),
    deviceFeatures: Object.freeze(deviceFeatures),
    limits: Object.freeze({
      maxTextureDimension1D: limits.maxTextureDimension1D,
      maxTextureDimension2D: limits.maxTextureDimension2D,
      maxTextureDimension3D: limits.maxTextureDimension3D,
      maxTextureArrayLayers: limits.maxTextureArrayLayers,
      maxBindGroups: limits.maxBindGroups,
      maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
      maxBufferSize: limits.maxBufferSize,
      maxComputeWorkgroupsPerDimension: limits.maxComputeWorkgroupsPerDimension,
      maxComputeInvocationsPerWorkgroup: limits.maxComputeInvocationsPerWorkgroup,
      maxComputeWorkgroupSizeX: limits.maxComputeWorkgroupSizeX
    }),
    preferredCanvasFormat: navigator.gpu.getPreferredCanvasFormat()
  });
}