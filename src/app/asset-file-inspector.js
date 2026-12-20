const SIGNATURES = Object.freeze([
  { format: "png", mimeType: "image/png", bytes: [0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a] },
  { format: "jpeg", mimeType: "image/jpeg", bytes: [0xff,0xd8,0xff] },
  { format: "webp", mimeType: "image/webp", ascii: "RIFF", offset: 0, extra: "WEBP", extraOffset: 8 },
  { format: "ktx2", mimeType: "image/ktx2", bytes: [0xab,0x4b,0x54,0x58,0x20,0x32,0x30,0xbb,0x0d,0x0a,0x1a,0x0a] },
  { format: "dds", mimeType: "image/vnd-ms.dds", ascii: "DDS " },
  { format: "exr", mimeType: "image/x-exr", bytes: [0x76,0x2f,0x31,0x01] }
]);

function matches(bytes, signature) {
  if (signature.bytes) {
    return bytes.length >= signature.bytes.length
      && signature.bytes.every((value, index) => bytes[index] === value);
  }
  if (signature.ascii) {
    const ascii = new TextDecoder("ascii").decode(bytes.subarray(signature.offset ?? 0, (signature.offset ?? 0) + signature.ascii.length));
    if (ascii !== signature.ascii) return false;
    if (signature.extra) {
      const extra = new TextDecoder("ascii").decode(bytes.subarray(signature.extraOffset, signature.extraOffset + signature.extra.length));
      return extra === signature.extra;
    }
    return true;
  }
  return false;
}

export function inspectAssetHeader(buffer, metadata = {}) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const name = typeof metadata.name === "string" ? metadata.name.slice(0, 255) : "unnamed";
  const size = Number(metadata.size ?? bytes.byteLength);
  const mimeType = typeof metadata.mimeType === "string" ? metadata.mimeType.slice(0, 160) : "application/octet-stream";
  if (!Number.isSafeInteger(size) || size < 0) throw new TypeError("Asset size must be a non-negative safe integer.");

  const extension = name.toLowerCase().split(".").pop();
  if (extension === "glb" || (bytes.length >= 4 && new TextDecoder("ascii").decode(bytes.subarray(0, 4)) === "glTF")) {
    if (bytes.length < 12) throw new Error("GLB header is incomplete.");
    if (new TextDecoder("ascii").decode(bytes.subarray(0, 4)) !== "glTF") throw new Error("GLB magic is invalid.");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = view.getUint32(4, true);
    const declaredLength = view.getUint32(8, true);
    if (version !== 2) throw new Error("Only glTF binary version 2 is supported.");
    if (declaredLength !== size) throw new Error("GLB declared length does not match the selected file size.");
    return { name, size, mimeType, format: "glb", signature: "glTF", headerValidated: true };
  }

  const detected = SIGNATURES.find(signature => matches(bytes, signature));
  const format = detected?.format ?? (extension === "gltf" ? "gltf-json" : "binary");
  if (extension === "gltf" && detected) throw new Error("A glTF JSON file contains an unexpected binary signature.");
  return {
    name, size, mimeType, format,
    detectedMimeType: detected?.mimeType ?? null,
    headerValidated: Boolean(detected)
  };
}
