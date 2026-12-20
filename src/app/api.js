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
  getJob: id => request("/api/jobs/" + encodeURIComponent(id))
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
