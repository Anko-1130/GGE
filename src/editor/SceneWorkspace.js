import { createDefaultEditorScene } from "../graphics/createDefaultEditorScene.js";

function makeId() {
  return globalThis.crypto?.randomUUID?.() ||
    `scene-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export class SceneWorkspace {
  constructor(initialScene) {
    if (!initialScene?.isScene) throw new TypeError("SceneWorkspace requires a Three.js Scene.");
    this.scenes = [];
    this.activeId = null;
    this.addExisting(initialScene, initialScene.name || "Main Scene", { activate: true });
  }

  addExisting(scene, name = scene?.name || "Scene", { id = makeId(), locked = false, update = null, activate = false } = {}) {
    if (!scene?.isScene) throw new TypeError("A scene document must contain a Three.js Scene.");
    if (this.scenes.some(item => item.id === id)) throw new Error("Scene IDs must be unique.");
    const document = { id, name: String(name).trim() || "Scene", scene, locked: Boolean(locked), update };
    scene.name = document.name;
    this.scenes.push(document);
    if (activate || this.activeId === null) this.activeId = id;
    return document;
  }

  create(name = "New Scene") {
    const scene = createDefaultEditorScene({ name }).scene;
    return this.addExisting(scene, name, { activate: true });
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
      ids.add(item.id);
    }
    this.scenes = documents;
    this.activeId = ids.has(activeId) ? activeId : documents[0].id;
    return this.active;
  }
}
