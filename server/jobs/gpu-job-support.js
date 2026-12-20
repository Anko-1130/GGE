export const GPU_JOB_KINDS = Object.freeze([
  "mesh.optimize", "texture.generate", "environment.bake", "lightmap.bake"
]);

export function resolveGpuJobKinds(adapter) {
  if (!adapter || typeof adapter !== "object") {
    throw new TypeError("GPU adapter must be an object.");
  }

  const genericHandler = typeof adapter.processJob === "function";
  const handlers = adapter.handlers && typeof adapter.handlers === "object" ? adapter.handlers : null;
  const advertised = adapter.capabilities?.jobKinds;
  let supported;

  if (advertised != null) {
    if (!Array.isArray(advertised) || advertised.some(kind => !GPU_JOB_KINDS.includes(kind))) {
      throw new Error("GPU adapter capabilities.jobKinds must contain supported GPU job kinds only.");
    }
    supported = [...new Set(advertised)];
  } else if (genericHandler) {
    supported = [...GPU_JOB_KINDS];
  } else if (handlers) {
    supported = Object.entries(handlers)
      .filter(([, handler]) => typeof handler === "function")
      .map(([kind]) => kind)
      .filter(kind => GPU_JOB_KINDS.includes(kind));
  } else {
    throw new Error("GPU adapter must expose processJob() or per-kind handlers.");
  }

  if (!supported.length) throw new Error("GPU adapter does not advertise any supported job kinds.");
  if (!genericHandler && supported.some(kind => typeof handlers?.[kind] !== "function")) {
    throw new Error("GPU adapter advertises job kinds without implementing matching handlers.");
  }
  return supported;
}
