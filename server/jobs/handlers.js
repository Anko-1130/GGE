import { readArtifactPrefix } from "../storage/artifact-store.js";

function countProjectObjects(document) {
  const roots = document.scenes ?? (document.scene ? [{ scene: document.scene }] : []);
  const stack = roots.map(item => item?.scene).filter(Boolean);
  let count = 0;
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    count++;
    if (count > 1000000) throw new Error("Project exceeds the 1,000,000 object analysis limit.");
    for (const child of node.children ?? []) stack.push(child);
  }
  return count;
}

export async function runCpuJob(job, { pool, artifacts, reportProgress = async () => {} }) {
  if (job.kind === "project.validate") {
    const document = job.payload?.document;
    if (!document || typeof document !== "object" || Array.isArray(document)) throw new Error("Project document is required.");
    if (document.format && document.format !== "GGE_PROJECT") throw new Error("Unsupported project document format.");
    return {
      valid: true, format: document.format ?? "legacy-scene",
      sceneCount: Array.isArray(document.scenes) ? document.scenes.length : 1,
      objectCount: countProjectObjects(document)
    };
  }

  if (job.kind === "asset.analyze") {
    const assets = job.payload?.assets;
    if (!Array.isArray(assets) || assets.length > 5000) throw new Error("Expected at most 5,000 asset descriptors.");
    const totals = { count: assets.length, bytes: 0, byType: {} };
    const normalized = assets.map(asset => {
      const name = typeof asset?.name === "string" ? asset.name.slice(0, 255) : "unnamed";
      const mimeType = typeof asset?.mimeType === "string" ? asset.mimeType.slice(0, 120) : "application/octet-stream";
      const size = Number(asset?.size ?? 0);
      if (!Number.isSafeInteger(size) || size < 0) throw new Error("Asset size must be a non-negative safe integer.");
      totals.bytes += size;
      if (!Number.isSafeInteger(totals.bytes)) throw new Error("Combined asset size is outside the supported range.");
      totals.byType[mimeType] = (totals.byType[mimeType] ?? 0) + 1;
      return { name, mimeType, size };
    });
    return { totals, assets: normalized };
  }

  if (job.kind === "asset.inspect") {
    const assetId = job.payload?.assetId;
    if (!artifacts) throw Object.assign(new Error("Asset object storage is not configured on this worker."), { retryable: false });
    if (typeof assetId !== "string") throw new Error("Asset identifier is required.");
    const { rows } = await pool.query(
      "SELECT id,owner_id,project_id,name,mime_type,byte_size,object_key FROM gge_assets WHERE id=$1",
      [assetId]
    );
    const asset = rows[0];
    if (!asset || asset.project_id !== job.project_id || asset.owner_id !== job.owner_id) {
      throw new Error("Asset is unavailable to this job.");
    }
    await reportProgress(35, "Inspecting uploaded asset");
    const prefix = await readArtifactPrefix(artifacts, asset.object_key, 32);
    if (!prefix.length) throw new Error("Uploaded asset is empty.");
    const extension = asset.name.toLowerCase().split(".").pop();
    let format = "binary";
    let validation = "unclassified";
    if (extension === "glb" || prefix.subarray(0, 4).toString("ascii") === "glTF") {
      if (prefix.length < 12 || prefix.subarray(0, 4).toString("ascii") !== "glTF") {
        throw new Error("The GLB header is invalid.");
      }
      const version = prefix.readUInt32LE(4);
      const declaredLength = prefix.readUInt32LE(8);
      if (version !== 2) throw new Error("Only glTF binary version 2 is supported.");
      if (declaredLength !== Number(asset.byte_size)) throw new Error("GLB declared length does not match the uploaded file size.");
      format = "glb";
      validation = "header-valid";
    } else if (extension === "gltf") {
      format = "gltf-json";
      validation = "content-uploaded";
    } else if (asset.mime_type.startsWith("image/")) {
      format = "image";
      validation = "content-uploaded";
    }
    await reportProgress(90, "Asset inspection complete");
    return {
      assetId, name: asset.name, mimeType: asset.mime_type,
      byteSize: Number(asset.byte_size), format, validation
    };
  }

  throw new Error("Unsupported CPU job kind: " + job.kind);
}

export async function runGpuJob(job, { gpuAdapter, artifacts, reportProgress, signal }) {
  if (!gpuAdapter) throw Object.assign(new Error("No GPU execution adapter is configured for this worker."), { retryable: false });
  const handler = gpuAdapter.handlers?.[job.kind] ?? gpuAdapter.processJob;
  if (typeof handler !== "function") {
    throw Object.assign(new Error("The configured GPU adapter does not implement " + job.kind + "."), { retryable: false });
  }
  return handler({
    job, artifacts, signal,
    reportProgress,
    capabilities: gpuAdapter.capabilities ?? {}
  });
}
