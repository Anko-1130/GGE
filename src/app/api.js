import { inspectAssetInBackground } from "./asset-preparation.js";

async function request(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin", ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers }
  });
  const payload = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(payload?.error ?? "Request failed with HTTP " + response.status);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export const ggeApi = Object.freeze({
  health: () => request("/api/health"),
  session: () => request("/api/session"),
  listProjects: () => request("/api/projects"),
  getProject: id => request("/api/projects/" + encodeURIComponent(id)),
  createProject: project => request("/api/projects", { method: "POST", body: JSON.stringify(project) }),
  updateProject: (id, project) => request("/api/projects/" + encodeURIComponent(id), {
    method: "PUT", body: JSON.stringify(project)
  }),
  deleteProject: id => request("/api/projects/" + encodeURIComponent(id), { method: "DELETE" }),
  createJob: (projectId, kind, payload) => request(
    "/api/projects/" + encodeURIComponent(projectId) + "/jobs",
    { method: "POST", body: JSON.stringify({ kind, payload }) }
  ),
  getJob: id => request("/api/jobs/" + encodeURIComponent(id)),
  listAssets: projectId => request("/api/projects/" + encodeURIComponent(projectId) + "/assets"),
  async uploadAsset(projectId, file) {
    if (typeof Blob === "undefined" || !(file instanceof Blob)) throw new TypeError("uploadAsset expects a File or Blob.");
    const inspection = await inspectAssetInBackground(file);
    const created = await request("/api/projects/" + encodeURIComponent(projectId) + "/assets", {
      method: "POST",
      body: JSON.stringify({ name: file.name || "asset.bin", mimeType: file.type || "application/octet-stream", size: file.size })
    });
    const response = await fetch(created.uploadUrl, {
      method: "PUT", credentials: "same-origin",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(payload?.error ?? "Asset upload failed with HTTP " + response.status);
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return { ...payload, inspection };
  },
  downloadAsset: id => "/api/assets/" + encodeURIComponent(id) + "/content"
});

export function connectRealtimeServices(store, { onError = () => {} } = {}) {
  let source;
  let disposed = false;
  Promise.all([ggeApi.health(), ggeApi.session()])
    .then(([health, session]) => {
      if (disposed) return;
      store.setConnection({ state: "online", storage: health.storage, worker: health.worker, session: session.mode });
      if (typeof EventSource === "undefined") return;
      source = new EventSource("/api/events");
      source.addEventListener("open", () => { if (!disposed) store.setConnection({ state: "online" }); });
      source.addEventListener("error", () => { if (!disposed) store.setConnection({ state: "reconnecting" }); });
      source.addEventListener("project.updated", event => {
        try { const payload = JSON.parse(event.data); if (payload.project) store.setProject(payload.project); }
        catch (error) { onError(error); }
      });
      source.addEventListener("job.updated", event => {
        try { const payload = JSON.parse(event.data); if (payload.job) store.upsertJob(payload.job); }
        catch (error) { onError(error); }
      });
    })
    .catch(error => {
      if (disposed) return;
      store.setConnection({ state: "offline", storage: "unavailable" });
      onError(error);
    });
  return () => { disposed = true; source?.close(); };
}
