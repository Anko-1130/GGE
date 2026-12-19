export const PATH_MATERIAL_STRIDE_BYTES = 96;
export const PATH_MATERIAL_TEXTURE_LAYER_SENTINEL = 0xffffffff;

function finiteVector(value, count, label, { minimum = -1e20, maximum = 1e20 } = {}) {
  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== count ||
      Array.from(value).some(component => !Number.isFinite(component) ||
        component < minimum || component > maximum || !Number.isFinite(Math.fround(component)))) {
    throw new TypeError(label + " must contain " + count + " finite float32 values in range.");
  }
  return Array.from(value);
}

function textureLayer(value, label) {
  if (value === undefined || value === null) return PATH_MATERIAL_TEXTURE_LAYER_SENTINEL;
  if (!Number.isSafeInteger(value) || value < 0 || value >= PATH_MATERIAL_TEXTURE_LAYER_SENTINEL) {
    throw new RangeError(label + " must be an unsigned texture-array layer index.");
  }
  return value;
}

export function packPathTracingMaterials(materials) {
  if (!Array.isArray(materials) || materials.length < 1) {
    throw new TypeError("Path tracing requires at least one material record.");
  }
  const records = new Float32Array(materials.length * 24);
  const textureLayers = new Uint32Array(records.buffer);
  materials.forEach((material, index) => {
    if (!material || typeof material !== "object") {
      throw new TypeError("Path tracing material " + index + " must be an object.");
    }
    const descriptor = material.userData?.ggePathTracingMaterial ?? material;
    const albedo = finiteVector(descriptor.albedo ?? [0.8, 0.8, 0.8], 3, "Material albedo", { minimum: 0, maximum: 1e4 });
    const emission = finiteVector(descriptor.emission ?? [0, 0, 0], 3, "Material emission", { minimum: 0, maximum: 1e12 });
    const sigmaA = finiteVector(descriptor.sigmaA ?? [0, 0, 0], 3, "Subsurface absorption", { minimum: 0, maximum: 1e6 });
    const sigmaS = finiteVector(descriptor.sigmaS ?? [0, 0, 0], 3, "Subsurface scattering", { minimum: 0, maximum: 1e6 });
    const roughness = descriptor.roughness ?? 0.5;
    const metalness = descriptor.metalness ?? 0;
    const ior = descriptor.ior ?? 1.3;
    const anisotropy = descriptor.anisotropy ?? 0;
    const subsurface = descriptor.subsurface === true;
    const thickness = descriptor.thickness ?? 1;
    for (const [label, value, minimum, maximum] of [
      ["roughness", roughness, 0.02, 1],
      ["metalness", metalness, 0, 1],
      ["IOR", ior, 1.001, 2.5],
      ["anisotropy", anisotropy, -0.95, 0.95],
      ["thickness", thickness, 0, 1e5]
    ]) {
      if (!Number.isFinite(value) || value < minimum || value > maximum || !Number.isFinite(Math.fround(value))) {
        throw new RangeError("Path tracing material " + label + " is outside its physical range.");
      }
    }
    const offset = index * 24;
    records.set([...albedo, roughness], offset);
    records.set([...emission, metalness], offset + 4);
    records.set([...sigmaA, ior], offset + 8);
    records.set([...sigmaS, anisotropy], offset + 12);
    records.set([subsurface ? 1 : 0, thickness, 0, 0], offset + 16);
    textureLayers.set([
      textureLayer(descriptor.baseColorTextureLayer, "baseColorTextureLayer"),
      textureLayer(descriptor.emissionTextureLayer, "emissionTextureLayer"),
      textureLayer(descriptor.metalRoughnessTextureLayer, "metalRoughnessTextureLayer"),
      textureLayer(descriptor.normalTextureLayer, "normalTextureLayer")
    ], offset + 20);
  });
  return records;
}

export function uploadPathTracingMaterials(device, materials, { label = "GGE Path Tracing Materials" } = {}) {
  if (!device || typeof device.createBuffer !== "function" || !device.queue?.writeBuffer) {
    throw new TypeError("uploadPathTracingMaterials requires an initialized GPUDevice.");
  }
  const records = packPathTracingMaterials(materials);
  if (records.byteLength > device.limits.maxStorageBufferBindingSize ||
      records.byteLength > device.limits.maxBufferSize) {
    throw new RangeError("Path tracing material table exceeds WebGPU storage-buffer limits.");
  }
  const buffer = device.createBuffer({
    label,
    size: records.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
  });
  device.queue.writeBuffer(buffer, 0, records);
  let disposed = false;
  return Object.freeze({
    buffer,
    materialCount: materials.length,
    dispose() {
      if (disposed) return;
      disposed = true;
      buffer.destroy();
    }
  });
}
