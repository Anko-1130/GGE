import { inspectAssetHeader } from "./asset-file-inspector.js";

let worker = null;
let nextId = 1;
const pending = new Map();

function failWorker(error) {
  worker?.terminate();
  worker = null;
  for (const entry of pending.values()) entry.reject(error);
  pending.clear();
}

function getWorker() {
  if (worker) return worker;
  if (typeof Worker === "undefined") return null;
  worker = new Worker(new URL("./asset-preparation.worker.js", import.meta.url), { type: "module" });
  worker.addEventListener("message", event => {
    const entry = pending.get(event.data?.id);
    if (!entry) return;
    pending.delete(event.data.id);
    if (event.data.ok) entry.resolve(event.data.result);
    else entry.reject(new Error(event.data.error || "Asset inspection failed."));
  });
  worker.addEventListener("error", event => {
    failWorker(new Error(event.message || "Asset preparation worker failed."));
  });
  return worker;
}

export async function inspectAssetInBackground(file) {
  if (!file || typeof file.slice !== "function" || !Number.isSafeInteger(file.size)) {
    throw new TypeError("inspectAssetInBackground expects a File or Blob.");
  }

  let activeWorker = null;
  try { activeWorker = getWorker(); }
  catch { worker = null; }
  if (!activeWorker) {
    const header = await file.slice(0, 64).arrayBuffer();
    return inspectAssetHeader(header, {
      name: file.name || "unnamed", size: file.size, mimeType: file.type
    });
  }

  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try { activeWorker.postMessage({ type: "inspect-asset", id, file }); }
    catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}

export function disposeAssetPreparationWorker() {
  worker?.terminate();
  worker = null;
  for (const entry of pending.values()) entry.reject(new Error("Asset preparation was disposed."));
  pending.clear();
}
