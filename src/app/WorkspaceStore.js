const MAIN_PANELS = new Set(["Graph", "Preview", "Inspector"]);
const DOCK_PANELS = new Set(["Project", "Asset Browser", "Console"]);

const initialState = {
  workspace: { mainPanel: "Graph", dockPanel: "Project", sceneFullscreen: false },
  selection: { objectIds: [], assetIds: [] },
  project: { id: null, name: "Untitled Project", revision: 0, dirty: false },
  jobs: [],
  connection: { state: "connecting", storage: "unknown", worker: "disabled" }
};

export function createWorkspaceStore(seed = {}) {
  let state = {
    ...initialState, ...seed,
    workspace: { ...initialState.workspace, ...(seed.workspace ?? {}) },
    selection: { ...initialState.selection, ...(seed.selection ?? {}) },
    project: { ...initialState.project, ...(seed.project ?? {}) },
    connection: { ...initialState.connection, ...(seed.connection ?? {}) },
    jobs: [...(seed.jobs ?? initialState.jobs)]
  };
  const listeners = new Set();
  const selectors = new Set();

  function update(next) {
    const value = typeof next === "function" ? next(state) : next;
    if (!value || value === state) return state;
    state = value;
    for (const listener of listeners) listener(state);
    for (const entry of selectors) {
      const selected = entry.selector(state);
      if (!entry.equals(selected, entry.value)) {
        const previous = entry.value;
        entry.value = selected;
        entry.listener(selected, previous, state);
      }
    }
    return state;
  }

  function setWorkspace(patch) {
    const workspace = { ...state.workspace, ...patch };
    if (!MAIN_PANELS.has(workspace.mainPanel)) throw new RangeError("Unknown main workspace panel.");
    if (!DOCK_PANELS.has(workspace.dockPanel)) throw new RangeError("Unknown dock workspace panel.");
    if (Object.keys(workspace).every(key => workspace[key] === state.workspace[key])) return state;
    return update(current => ({ ...current, workspace }));
  }

  return Object.freeze({
    getSnapshot: () => state,
    subscribe(listener) {
      if (typeof listener !== "function") throw new TypeError("listener must be a function");
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeSelector(selector, listener, equals = Object.is) {
      if (typeof selector !== "function" || typeof listener !== "function") throw new TypeError("selector and listener must be functions");
      const entry = { selector, listener, equals, value: selector(state) };
      selectors.add(entry);
      return () => selectors.delete(entry);
    },
    setWorkspace,
    setMainPanel: mainPanel => setWorkspace({ mainPanel }),
    setDockPanel: dockPanel => setWorkspace({ dockPanel }),
    setSelection(selection) {
      const next = {
        objectIds: [...new Set(selection?.objectIds ?? [])],
        assetIds: [...new Set(selection?.assetIds ?? [])]
      };
      if (next.objectIds.length === state.selection.objectIds.length
        && next.assetIds.length === state.selection.assetIds.length
        && next.objectIds.every((id, index) => id === state.selection.objectIds[index])
        && next.assetIds.every((id, index) => id === state.selection.assetIds[index])) return state;
      return update(current => ({ ...current, selection: next }));
    },
    setProject(project) { return update(current => ({ ...current, project: { ...current.project, ...project } })); },
    setConnection(connection) { return update(current => ({ ...current, connection: { ...current.connection, ...connection } })); },
    upsertJob(job) {
      return update(current => {
        const index = current.jobs.findIndex(item => item.id === job.id);
        const jobs = current.jobs.slice();
        if (index < 0) jobs.unshift(job);
        else jobs[index] = { ...jobs[index], ...job };
        return { ...current, jobs };
      });
    },
    removeJob(id) {
      return update(current => {
        const jobs = current.jobs.filter(job => job.id !== id);
        return jobs.length === current.jobs.length ? current : { ...current, jobs };
      });
    }
  });
}
