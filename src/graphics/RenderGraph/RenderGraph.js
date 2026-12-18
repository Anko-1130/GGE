function stableKey(value) {
  if (Array.isArray(value)) return `[${value.map(stableKey).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${key}:${stableKey(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export class RenderGraph {
  constructor({ label = "GGE Frame Graph" } = {}) {
    this.label = label;
    this.resources = new Map();
    this.passes = [];
    this.compiled = null;
    this.frame = 0;
    this.disposed = false;
  }

  createResource(name, descriptor, { transient = true } = {}) {
    this.#assertActive();
    this.#assertNewResource(name);
    this.resources.set(name, { name, descriptor: structuredClone(descriptor), transient: Boolean(transient), imported: false });
    this.compiled = null;
    return name;
  }

  importResource(name, descriptor = {}) {
    this.#assertActive();
    this.#assertNewResource(name);
    this.resources.set(name, { name, descriptor: structuredClone(descriptor), transient: false, imported: true });
    this.compiled = null;
    return name;
  }

  addPass(name, { reads = [], writes = [], after = [], execute = () => {} } = {}) {
    this.#assertActive();
    if (!name || this.passes.some((pass) => pass.name === name)) throw new Error(`Render pass "${name}" is empty or duplicated.`);
    if (typeof execute !== "function") throw new TypeError(`Render pass "${name}" requires an execute callback.`);

    const readSet = new Set(reads);
    const writeSet = new Set(writes);
    for (const resource of [...readSet, ...writeSet]) {
      if (!this.resources.has(resource)) throw new Error(`Pass "${name}" references unknown resource "${resource}".`);
    }
    for (const resource of readSet) {
      if (writeSet.has(resource)) throw new Error(`Pass "${name}" reads and writes "${resource}" in one pass; feedback must be modeled explicitly.`);
    }

    this.passes.push({ name, reads: [...readSet], writes: [...writeSet], after: [...after], execute });
    this.compiled = null;
    return this;
  }

  compile() {
    this.#assertActive();
    const count = this.passes.length;
    const edges = Array.from({ length: count }, () => new Set());
    const indegree = new Array(count).fill(0);
    const passIndex = new Map(this.passes.map((pass, index) => [pass.name, index]));
    const lastWriter = new Map();
    const readersSinceWrite = new Map();

    const addEdge = (from, to) => {
      if (from === to || edges[from].has(to)) return;
      edges[from].add(to);
      indegree[to] += 1;
    };

    for (let index = 0; index < count; index += 1) {
      const pass = this.passes[index];
      for (const dependency of pass.after) {
        const dependencyIndex = passIndex.get(dependency);
        if (dependencyIndex === undefined) throw new Error(`Pass "${pass.name}" depends on unknown pass "${dependency}".`);
        addEdge(dependencyIndex, index);
      }

      for (const resourceName of pass.reads) {
        const previousWriter = lastWriter.get(resourceName);
        const resource = this.resources.get(resourceName);
        if (previousWriter === undefined && !resource.imported) {
          throw new Error(`Read-before-write: "${pass.name}" reads transient resource "${resourceName}" before it is produced.`);
        }
        if (previousWriter !== undefined) addEdge(previousWriter, index);
        if (!readersSinceWrite.has(resourceName)) readersSinceWrite.set(resourceName, new Set());
        readersSinceWrite.get(resourceName).add(index);
      }

      for (const resourceName of pass.writes) {
        const previousWriter = lastWriter.get(resourceName);
        if (previousWriter !== undefined) addEdge(previousWriter, index);
        const readers = readersSinceWrite.get(resourceName);
        if (readers) {
          for (const reader of readers) addEdge(reader, index);
          readers.clear();
        }
        lastWriter.set(resourceName, index);
      }
    }

    const ready = [];
    for (let index = 0; index < count; index += 1) if (indegree[index] === 0) ready.push(index);
    const ordered = [];
    while (ready.length) {
      ready.sort((a, b) => a - b);
      const current = ready.shift();
      ordered.push(current);
      for (const next of edges[current]) {
        indegree[next] -= 1;
        if (indegree[next] === 0) ready.push(next);
      }
    }
    if (ordered.length !== count) {
      const cycle = this.passes.filter((pass, index) => indegree[index] > 0).map((pass) => pass.name);
      throw new Error(`Render graph dependency cycle: ${cycle.join(" -> ")}.`);
    }

    const passes = ordered.map((index) => this.passes[index]);
    const position = new Map(passes.map((pass, index) => [pass.name, index]));
    const resources = [];
    const slots = [];

    for (const resource of this.resources.values()) {
      let firstUse = Infinity;
      let lastUse = -1;
      for (const pass of passes) {
        if (pass.reads.includes(resource.name) || pass.writes.includes(resource.name)) {
          const current = position.get(pass.name);
          firstUse = Math.min(firstUse, current);
          lastUse = Math.max(lastUse, current);
        }
      }

      let aliasSlot = null;
      if (resource.transient && !resource.imported && lastUse >= 0) {
        const key = stableKey(resource.descriptor);
        let slot = slots.find((candidate) => candidate.key === key && candidate.lastUse < firstUse);
        if (!slot) {
          slot = { id: slots.length, key, lastUse };
          slots.push(slot);
        } else {
          slot.lastUse = lastUse;
        }
        aliasSlot = slot.id;
      }

      resources.push({
        name: resource.name, descriptor: resource.descriptor,
        firstUse, lastUse, aliasSlot, imported: resource.imported
      });
    }

    this.compiled = Object.freeze({
      label: this.label,
      passes: Object.freeze(passes),
      resources: Object.freeze(resources),
      transientAliasSlotCount: slots.length
    });
    return this.compiled;
  }

  execute(context = {}) {
    this.#assertActive();
    const plan = this.compiled || this.compile();
    this.frame += 1;
    for (const pass of plan.passes) {
      pass.execute(context, { frame: this.frame, pass: pass.name, resources: plan.resources });
    }
  }

  dispose() {
    if (this.disposed) return;
    this.resources.clear();
    this.passes.length = 0;
    this.compiled = null;
    this.disposed = true;
  }

  #assertNewResource(name) {
    if (!name || typeof name !== "string" || this.resources.has(name)) throw new Error(`Render resource "${name}" is empty or duplicated.`);
  }

  #assertActive() {
    if (this.disposed) throw new Error("RenderGraph has been disposed.");
  }
}