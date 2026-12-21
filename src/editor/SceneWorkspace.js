import { createDefaultEditorScene } from "../graphics/createDefaultEditorScene.js";

function makeId() {
  return globalThis.crypto?.randomUUID?.() ||
    `scene-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export class SceneWorkspace {
  constructor(initialScene, options = {}) {
    if (!initialScene?.isScene) throw new TypeError("SceneWorkspace requires a Three.js Scene.");
    this.scenes = [];
    this.activeId = null;
    this.addExisting(initialScene, initialScene.name || "Main Scene", {
      ...options,
      activate: true
    });
  }

  addExisting(scene, name = scene?.name || "Scene", {
    id = makeId(),
    locked = false,
    update = null,
    camera = null,
    controlsFactory = null,
    dispose = null,
    activate = false
  } = {}) {
    if (!scene?.isScene) throw new TypeError("A scene document must contain a Three.js Scene.");
    if (this.scenes.some(item => item.id === id)) throw new Error("Scene IDs must be unique.");
    if (camera !== null && !camera?.isCamera) throw new TypeError("Scene camera must be a Three.js Camera.");
    if (controlsFactory !== null && typeof controlsFactory !== "function") {
      throw new TypeError("Scene controlsFactory must be a function or null.");
    }
    if (update !== null && typeof update !== "function") {
      throw new TypeError("Scene update must be a function or null.");
    }
    if (dispose !== null && typeof dispose !== "function") {
      throw new TypeError("Scene dispose must be a function or null.");
    }
    const document = {
      id,
      name: String(name).trim() || "Scene",
      scene,
      camera,
      controlsFactory,
      update,
      dispose,
      locked: Boolean(locked)
    };
    scene.name = document.name;
    this.scenes.push(document);
    if (activate || this.activeId === null) this.activeId = id;
    return document;
  }

  create(name = "New Scene") {
    const template = createDefaultEditorScene({ name });
    return this.addExisting(template.scene, name, {
      camera: template.camera,
      controlsFactory: template.controlsFactory,
      dispose: template.dispose,
      activate: true
    });
  }

  async enableNightSky(id = this.activeId) {
    const document = this.get(id);
    if (!document) throw new Error("Scene not found.");
    const { ensureNightSky } = await import("../graphics/Environment/NightSky.js");
    return ensureNightSky(document.scene);
  }

  get active() {
    return this.scenes.find(item => item.id === this.activeId) || null;
  }

  get(id) {
    return this.scenes.find(item => item.id === id) || null;
  }

  activate(id) {
    const document = this.get(id);
    if (!document) throw new Error("Scene not found.");
    this.activeId = id;
    return document;
  }

  rename(id, name) {
    const document = this.get(id);
    if (!document) throw new Error("Scene not found.");
    if (document.locked) throw new Error("This scene is locked.");
    const nextName = String(name).trim();
    if (!nextName) throw new TypeError("Scene name cannot be empty.");
    document.name = nextName;
    document.scene.name = nextName;
    return document;
  }

  setLocked(id, locked) {
    const document = this.get(id);
    if (!document) throw new Error("Scene not found.");
    document.locked = Boolean(locked);
    return document;
  }

  remove(id) {
    if (this.scenes.length <= 1) throw new Error("The last scene cannot be removed.");
    const index = this.scenes.findIndex(item => item.id === id);
    if (index < 0) throw new Error("Scene not found.");
    const [removed] = this.scenes.splice(index, 1);
    if (this.activeId === id) this.activeId = this.scenes[Math.max(0, index - 1)].id;
    return { removed, active: this.active };
  }

  reset(documents, activeId = null) {
    if (!Array.isArray(documents) || documents.length === 0) throw new TypeError("At least one scene is required.");
    const ids = new Set();
    for (const item of documents) {
      if (!item?.scene?.isScene || !item.id || ids.has(item.id)) {
        throw new TypeError("Invalid or duplicate scene document.");
      }
      if (item.camera != null && !item.camera?.isCamera) {
        throw new TypeError("Scene camera must be a Three.js Camera.");
      }
      ids.add(item.id);
    }
    const nextScenes = [...documents];
    const retainedSceneObjects = new Set(nextScenes.map(item => item.scene));
    const removed = this.scenes.filter(item => !retainedSceneObjects.has(item.scene));

    // Commit the new workspace state before releasing the old documents.
    // This keeps selection/activation deterministic even if a cleanup hook
    // throws, and avoids disposing scene instances that were intentionally reused.
    this.scenes = nextScenes;
    this.activeId = ids.has(activeId) ? activeId : nextScenes[0].id;
    this.lastDisposeErrors = [];
    for (const document of removed) {
      try {
        this.disposeRemoved(document);
      } catch (error) {
        this.lastDisposeErrors.push({ id: document.id, error });
      }
    }
    return this.active;
  }

  disposeRemoved(document) {
    document?.dispose?.();
  }

  consumeDisposeErrors() {
    const errors = this.lastDisposeErrors || [];
    this.lastDisposeErrors = [];
    return errors;
  }
}
