let nextWorldId = 1;

export class World {
  constructor() {
    this.id = nextWorldId++;
    this.nextEntityId = 1;
    this.entities = new Map();
    this.components = new Map();
    this.disposed = false;
  }

  createEntity(name = "") {
    this.#assertActive();
    const entity = Object.freeze({ id: this.nextEntityId++, worldId: this.id, name: String(name) });
    this.entities.set(entity.id, entity);
    return entity;
  }

  destroyEntity(entity) {
    this.#assertEntity(entity);
    for (const store of this.components.values()) store.delete(entity.id);
    return this.entities.delete(entity.id);
  }

  addComponent(entity, component) {
    this.#assertEntity(entity);
    if (!component || typeof component !== "object") throw new TypeError("ECS components must be non-null objects.");
    const type = component.type || component.constructor;
    let store = this.components.get(type);
    if (!store) this.components.set(type, store = new Map());
    store.set(entity.id, component);
    return component;
  }

  removeComponent(entity, type) {
    this.#assertEntity(entity);
    return this.components.get(type)?.delete(entity.id) || false;
  }

  getComponent(entity, type) {
    this.#assertEntity(entity);
    return this.components.get(type)?.get(entity.id);
  }

  hasComponent(entity, type) {
    this.#assertEntity(entity);
    return this.components.get(type)?.has(entity.id) || false;
  }

  query(...types) {
    this.#assertActive();
    if (!types.length) return [];
    const stores = types.map((type) => this.components.get(type));
    if (stores.some((store) => !store)) return [];
    const ordered = [...stores].sort((a, b) => a.size - b.size);
    const [smallest, ...rest] = ordered;
    const matches = [];
    for (const [id, first] of smallest) {
      const components = [first];
      let found = true;
      for (const store of rest) {
        const component = store.get(id);
        if (component === undefined) { found = false; break; }
        components.push(component);
      }
      if (found) matches.push([this.entities.get(id), ...components]);
    }
    return matches;
  }

  get entityCount() { return this.entities.size; }

  dispose() {
    if (this.disposed) return;
    this.components.clear();
    this.entities.clear();
    this.disposed = true;
  }

  #assertActive() {
    if (this.disposed) throw new Error("ECS World has been disposed.");
  }

  #assertEntity(entity) {
    this.#assertActive();
    if (!entity || entity.worldId !== this.id || !this.entities.has(entity.id)) {
      throw new Error("Entity does not belong to this active ECS World.");
    }
  }
}