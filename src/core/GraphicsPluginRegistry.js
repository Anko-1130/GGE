export class GraphicsPluginRegistry {
  constructor() {
    this.plugins = new Map();
    this.initialized = [];
    this.sorted = null;
    this.state = "idle";
  }

  register(plugin) {
    if (this.state !== "idle") throw new Error("Graphics plugins can only be registered before initialization.");
    this.#validatePlugin(plugin);
    if (this.plugins.has(plugin.name)) throw new Error(`Graphics plugin "${plugin.name}" is already registered.`);
    this.plugins.set(plugin.name, { ...plugin, dependencies: [...(plugin.dependencies || [])] });
    this.sorted = null;
    return plugin;
  }

  async install(plugin, context) {
    if (this.state !== "ready") {
      throw new Error("Graphics plugins can be installed after initialization only when the registry is ready.");
    }
    this.#validatePlugin(plugin);
    if (this.plugins.has(plugin.name)) throw new Error(`Graphics plugin "${plugin.name}" is already registered.`);
    const dependencies = [...(plugin.dependencies || [])];
    for (const dependency of dependencies) {
      if (!this.plugins.has(dependency) || !this.initialized.some(entry => entry.name === dependency)) {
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
      const cleanupErrors = [];
      try { await record.dispose?.(context); }
      catch (cleanupError) { cleanupErrors.push(cleanupError); }
      this.plugins.delete(record.name);
      if (cleanupErrors.length) {
        throw new AggregateError([error, ...cleanupErrors],
          `Graphics plugin "${record.name}" installation failed and cleanup was incomplete.`);
      }
      throw new Error(`Graphics plugin "${record.name}" installation failed: ${error.message}`, { cause: error });
    }
  }

  #validatePlugin(plugin) {
    if (!plugin || typeof plugin.name !== "string" || !plugin.name.trim()) {
      throw new TypeError("Graphics plugins require a stable name.");
    }
    if (plugin.dependencies && !Array.isArray(plugin.dependencies)) {
      throw new TypeError("Plugin dependencies must be an array.");
    }
    for (const hook of ["initialize", "update", "dispose"]) {
      if (plugin[hook] != null && typeof plugin[hook] !== "function") {
        throw new TypeError(`Graphics plugin "${plugin.name}" ${hook} hook must be a function.`);
      }
    }
  }

  resolveOrder() {
    const state = new Map();
    const order = [];
    const visit = (name, chain = []) => {
      const plugin = this.plugins.get(name);
      if (!plugin) throw new Error(`Missing graphics plugin dependency "${name}".`);
      if (state.get(name) === "complete") return;
      if (state.get(name) === "visiting") {
        throw new Error(`Graphics plugin dependency cycle: ${[...chain, name].join(" -> ")}.`);
      }
      state.set(name, "visiting");
      for (const dependency of plugin.dependencies) visit(dependency, [...chain, name]);
      state.set(name, "complete");
      order.push(plugin);
    };
    for (const name of this.plugins.keys()) visit(name);
    this.sorted = order;
    return order.map(plugin => plugin.name);
  }

  async initialize(context) {
    if (this.state === "ready") return;
    if (this.state !== "idle") throw new Error(`Cannot initialize plugins from state "${this.state}".`);
    this.state = "initializing";
    let currentPlugin = null;
    try {
      const order = this.sorted || (this.resolveOrder(), this.sorted);
      for (const plugin of order) {
        currentPlugin = plugin;
        await plugin.initialize?.(context);
        this.initialized.push(plugin);
        currentPlugin = null;
      }
      this.state = "ready";
    } catch (error) {
      const cleanupErrors = [];
      // A plugin that rejects initialize() may already own GPU allocations.
      if (currentPlugin) {
        try { await currentPlugin.dispose?.(context); }
        catch (cleanupError) { cleanupErrors.push(cleanupError); }
      }
      try { await this.#disposeInitialized(context); }
      catch (cleanupError) { cleanupErrors.push(cleanupError); }
      this.state = "failed";
      if (cleanupErrors.length) {
        throw new AggregateError([error, ...cleanupErrors],
          "Graphics plugin initialization failed and rollback was incomplete.");
      }
      throw new Error(`Graphics plugin initialization failed: ${error.message}`, { cause: error });
    }
  }

  update(context, deltaTime, elapsedTime) {
    if (this.state !== "ready") return;
    for (const plugin of this.initialized) plugin.update?.(context, deltaTime, elapsedTime);
  }

  async dispose(context) {
    if (this.state === "disposed") return;
    let cleanupError = null;
    try { await this.#disposeInitialized(context); }
    catch (error) { cleanupError = error; }
    finally { this.state = "disposed"; }
    if (cleanupError) throw cleanupError;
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
