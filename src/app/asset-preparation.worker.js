import { inspectAssetHeader } from "./asset-file-inspector.js";

self.addEventListener("message", async event => {
  const message = event.data;
  if (!message || message.type !== "inspect-asset" || !Number.isSafeInteger(message.id)) return;
  try {
    const file = message.file;
    if (!file || typeof file.slice !== "function" || !Number.isSafeInteger(file.size)) {
      throw new TypeError("A browser File or Blob is required.");
    }
    const header = await file.slice(0, 64).arrayBuffer();
    const result = inspectAssetHeader(header, {
      name: file.name || message.name,
      size: file.size,
      mimeType: file.type
    });
    self.postMessage({ id: message.id, ok: true, result });
  } catch (error) {
    self.postMessage({
      id: message.id, ok: false,
      error: String(error?.message ?? error).slice(0, 500)
    });
  }
});
