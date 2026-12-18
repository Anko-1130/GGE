export class GPUResourceRegistry {
  constructor() {
    this.device = null;
    this.resources = new Map();
    this.nextId = 1;
    this.disposed = false;
  }

  attachDevice(device) {
    if (!device) throw new TypeError("GPUResourceRegistry requires a GPUDevice.");
    if (this.device && this.device !== device) throw new Error("GPUResourceRegistry cannot change its device.");
    this.device = device;
  }

  track(resource, { label = "unnamed-gpu-resource", bytes = 0, dispose = null } = {}) {
    this.#assertActive();
    if (!resource) throw new TypeError("Cannot track an empty GPU resource.");
    const id = this.nextId++;
    this.resources.set(id, {
      resource, label, bytes: Math.max(0, Number(bytes) || 0),
      dispose: dispose || (() => resource.destroy?.())
    });
    return resource;
  }

  createBuffer(descriptor) {
    this.#assertDevice();
    if (!Number.isSafeInteger(descriptor?.size) || descriptor.size <= 0 || descriptor.size % 4 !== 0) {
      throw new RangeError("GPU buffer size must be a positive multiple of 4 bytes.");
    }
    const buffer = this.device.createBuffer(descriptor);
    return this.track(buffer, { label: descriptor.label || "gpu-buffer", bytes: descriptor.size });
  }

  createTexture(descriptor) {
    this.#assertDevice();
    if (!descriptor?.size) throw new TypeError("GPU texture descriptors require a size.");
    const texture = this.device.createTexture(descriptor);
    const size = typeof descriptor.size === "number" ? { width: descriptor.size, height: 1, depthOrArrayLayers: 1 } : descriptor.size;
    const estimate = (size.width || 1) * (size.height || 1) * (size.depthOrArrayLayers || 1) * 4;
    return this.track(texture, { label: descriptor.label || "gpu-texture", bytes: estimate });
  }

  release(resource) {
    for (const [id, entry] of this.resources) {
      if (entry.resource !== resource) continue;
      this.resources.delete(id);
      entry.dispose();
      return true;
    }
    return false;
  }

  disposeAll() {
    if (this.disposed) return;
    const entries = [...this.resources.values()].reverse();
    this.resources.clear();
    for (const entry of entries) {
      try { entry.dispose(); }
      catch (error) { console.warn(`[GGE] Failed to dispose "${entry.label}".`, error); }
    }
    this.disposed = true;
  }

  get stats() {
    let estimatedBytes = 0;
    for (const entry of this.resources.values()) estimatedBytes += entry.bytes;
    return { count: this.resources.size, estimatedBytes };
  }

  #assertDevice() {
    this.#assertActive();
    if (!this.device) throw new Error("Attach a GPUDevice before allocating resources.");
  }

  #assertActive() {
    if (this.disposed) throw new Error("GPUResourceRegistry has been disposed.");
  }
}