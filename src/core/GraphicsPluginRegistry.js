export class GraphicsPluginRegistry {
  constructor() {
    this.plugins = new Map();
    this.initialized = [];
    this.sorted = null;
    this.state = "idle";
  }

  register(plugin) {
    if (this.state !== "idle") throw new Error("Graphics plugins can only be registered before initialization.");
    if (!plugin || typeof plugin.name !== "string" || !plugin.name.trim()) throw new TypeError("Graphics plugins require a stable name.");
    if (this.plugins.has(plugin.name)) throw new Error(`Graphics plugin "${plugin.name}" is already registered.`);
    if (plugin.dependencies && !Array.isArray(plugin.dependencies)) throw new TypeError("Plugin dependencies must be an array.");
    this.plugins.set(plugin.name, {
      ...plugin,
      dependencies: [...(plugin.dependencies || [])]
    });
    this.sorted = null;
    return plugin;
  }

  async install(plugin, context) {
    if (this.state !== "ready") {
      throw new Error("Graphics plugins can be installed after initialization only when the registry is ready.");
    }
    if (!plugin || typeof plugin.name !== "string" || !plugin.name.trim()) {
      throw new TypeError("Graphics plugins require a stable name.");
    }
    if (this.plugins.has(plugin.name)) throw new Error(`Graphics plugin "${plugin.name}" is already registered.`);
    if (plugin.dependencies && !Array.isArray(plugin.dependencies)) {
      throw new TypeError("Plugin dependencies must be an array.");
    }
    const dependencies = [...(plugin.dependencies || [])];
    for (const dependency of dependencies) {
      if (!this.plugins.has(dependency) ||
          !this.initialized.some(entry => entry.name === dependency)) {
        throw new Error(`Graphics plugin "${plugin.name}" requires initialized dependency "${dependency}".`);
      }
    }
    const record = { ...plugin, dependencies };
    this.plugins.set(record.name, record);
    try {
      await record.initialize?.(context);
      this.initialized.push(record);
      return record;
    } catch (error) {
      try { await record.dispose?.(context); } catch {}
      this.plugins.delete(record.name);
      throw new Error(`Graphics plugin "${record.name}" installation failed: ${error.message}`, { cause: error });
    }
  }

  resolveOrder() {
    const state = new Map();
    const order = [];
    const visit = (name, chain = []) => {
      const plugin = this.plugins.get(name);
      if (!plugin) throw new Error(`Missing graphics plugin dependency "${name}".`);
      if (state.get(name) === "complete") return;
      if (state.get(name) === "visiting") throw new Error(`Graphics plugin dependency cycle: ${[...chain, name].join(" -> ")}.`);
      state.set(name, "visiting");
      for (const dependency of plugin.dependencies) visit(dependency, [...chain, name]);
      state.set(name, "complete");
      order.push(plugin);
    };
    for (const name of this.plugins.keys()) visit(name);
    this.sorted = order;
    return order.map((plugin) => plugin.name);
  }

  async initialize(context) {
    if (this.state === "ready") return;
    if (this.state !== "idle") throw new Error(`Cannot initialize plugins from state "${this.state}".`);
    this.state = "initializing";
    const order = this.sorted || (this.resolveOrder(), this.sorted);
    try {
      for (const plugin of order) {
        await plugin.initialize?.(context);
        this.initialized.push(plugin);
      }
      this.state = "ready";
    } catch (error) {
      await this.#disposeInitialized(context);
      this.state = "failed";
      throw new Error(`Graphics plugin initialization failed: ${error.message}`, { cause: error });
    }
  }

  update(context, deltaTime, elapsedTime) {
    if (this.state !== "ready") return;
    for (const plugin of this.initialized) plugin.update?.(context, deltaTime, elapsedTime);
  }

  async dispose(context) {
    if (this.state === "disposed") return;
    await this.#disposeInitialized(context);
    this.state = "disposed";
  }

  async #disposeInitialized(context) {
    const errors = [];
    for (const plugin of [...this.initialized].reverse()) {
      try { await plugin.dispose?.(context); }
      catch (error) { errors.push(error); }
    }
    this.initialized.length = 0;
    if (errors.length) throw new AggregateError(errors, "One or more graphics plugins failed to dispose.");
  }
}