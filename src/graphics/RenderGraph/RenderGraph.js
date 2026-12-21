function validatePassNames(values, label, passName) {
  if (!Array.isArray(values)) {
    throw new TypeError(`Render pass "${passName}" ${label} must be an array of resource or pass names.`);
  }
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new TypeError(`Render pass "${passName}" contains an invalid ${label} entry.`);
    }
    if (seen.has(value)) {
      throw new Error(`Render pass "${passName}" contains duplicate ${label} entry "${value}".`);
    }
    seen.add(value);
  }
  return [...values];
}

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
    this.physicalResources = new Map();
    this.ownedResources = new Set();
    this.frame = 0;
    this.disposed = false;
  }

  createResource(name, descriptor = {}, { transient = true } = {}) {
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
    if (typeof name !== "string" || name.trim().length === 0 || this.passes.some((pass) => pass.name === name)) {
      throw new Error(`Render pass "${name}" is empty or duplicated.`);
    }
    if (typeof execute !== "function") throw new TypeError(`Render pass "${name}" requires an execute callback.`);
    const normalizedReads = validatePassNames(reads, "reads", name);
    const normalizedWrites = validatePassNames(writes, "writes", name);
    const normalizedAfter = validatePassNames(after, "dependencies", name);
    if (normalizedAfter.includes(name)) {
      throw new Error(`Render pass "${name}" cannot depend on itself.`);
    }
    const readSet = new Set(normalizedReads);
    const writeSet = new Set(normalizedWrites);
    for (const resource of [...readSet, ...writeSet]) {
      if (!this.resources.has(resource)) throw new Error(`Pass "${name}" references unknown resource "${resource}".`);
    }
    for (const resource of readSet) {
      if (writeSet.has(resource)) throw new Error(`Pass "${name}" reads and writes "${resource}" in one pass; feedback must be modeled explicitly.`);
    }
    this.passes.push({ name, reads: normalizedReads, writes: normalizedWrites, after: normalizedAfter, execute });
    this.compiled = null;
    return this;
  }

  compile() {
    this.#assertActive();
    const count = this.passes.length;
    const edges = Array.from({ length: count }, () => new Set());
    const indegree = new Array(count).fill(0);
    const passIndex = new Map(this.passes.map((pass, index) => [pass.name, index]));
    const addEdge = (from, to) => {
      if (from === to || edges[from].has(to)) return;
      edges[from].add(to);
      indegree[to] += 1;
    };

    for (let index = 0; index < count; index += 1) {
      for (const dependency of this.passes[index].after) {
        const dependencyIndex = passIndex.get(dependency);
        if (dependencyIndex === undefined) throw new Error(`Pass "${this.passes[index].name}" depends on unknown pass "${dependency}".`);
        addEdge(dependencyIndex, index);
      }
    }

    for (const resource of this.resources.values()) {
      const writers = [];
      const readers = [];
      this.passes.forEach((pass, index) => {
        if (pass.writes.includes(resource.name)) writers.push(index);
        if (pass.reads.includes(resource.name)) readers.push(index);
      });
      if (!resource.imported && readers.length > 0 && writers.length === 0) {
        throw new Error(`Read-before-write: transient resource "${resource.name}" has readers but no producer.`);
      }
      for (let index = 1; index < writers.length; index += 1) addEdge(writers[index - 1], writers[index]);
      for (const reader of readers) {
        const previousWriter = writers.filter((writer) => writer < reader).at(-1);
        const nextWriter = writers.find((writer) => writer > reader);
        const producer = previousWriter ?? writers[0];
        if (producer !== undefined) addEdge(producer, reader);
        if (previousWriter !== undefined && nextWriter !== undefined) addEdge(reader, nextWriter);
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
      resources.push({
        name: resource.name,
        descriptor: resource.descriptor,
        firstUse,
        lastUse,
        aliasSlot: null,
        imported: resource.imported,
        transient: resource.transient
      });
    }

    // Assign physical slots in lifetime order, not declaration order. This keeps
    // aliasing effective even when resources are registered in a different order.
    const slots = [];
    const aliasCandidates = resources
      .filter((resource) => resource.transient && !resource.imported && resource.lastUse >= 0)
      .sort((a, b) => a.firstUse - b.firstUse || a.lastUse - b.lastUse || a.name.localeCompare(b.name));
    for (const resource of aliasCandidates) {
      const key = stableKey(resource.descriptor);
      let slot = slots.find((candidate) => candidate.key === key && candidate.lastUse < resource.firstUse);
      if (!slot) {
        slot = { id: slots.length, key, lastUse: resource.lastUse };
        slots.push(slot);
      } else {
        slot.lastUse = resource.lastUse;
      }
      resource.aliasSlot = slot.id;
    }

    this.compiled = Object.freeze({
      label: this.label,
      passes: Object.freeze(passes),
      resources: Object.freeze(resources.map(({ transient, ...resource }) => resource)),
      transientAliasSlotCount: slots.length
    });
    return this.compiled;
  }

  allocate(device, { externalResources = {} } = {}) {
    this.#assertActive();
    if (!device || typeof device.createTexture !== "function" || typeof device.createBuffer !== "function") {
      throw new TypeError("RenderGraph allocation requires a GPUDevice-like object.");
    }
    // Build the replacement allocation set before touching the current one.
    // If a device allocation throws, the previously valid graph resources remain
    // available and the caller can continue using the last committed frame.
    const plan = this.compiled || this.compile();
    const allocations = new Map();
    const resolved = new Map(Object.entries(externalResources));

    try {
      for (const resource of plan.resources) {
        if (resource.imported || resource.lastUse < 0) continue;
        const source = resource.descriptor;
        const kind = source.kind;
        const gpuDescriptor = source.gpuDescriptor;
        if (!gpuDescriptor || typeof gpuDescriptor !== "object") {
          throw new Error(`Resource "${resource.name}" requires an explicit gpuDescriptor for physical allocation.`);
        }
        const key = resource.aliasSlot === null ? `persistent:${resource.name}` : `transient:${resource.aliasSlot}`;
        let physical = allocations.get(key);
        if (!physical) {
          if (kind === "texture") physical = device.createTexture({ ...gpuDescriptor, label: gpuDescriptor.label || `GGE ${resource.name}` });
          else if (kind === "buffer") physical = device.createBuffer({ ...gpuDescriptor, label: gpuDescriptor.label || `GGE ${resource.name}` });
          else throw new Error(`Resource "${resource.name}" has unsupported physical kind "${kind}".`);
          allocations.set(key, physical);
        }
        resolved.set(resource.name, physical);
      }
    } catch (error) {
      const replacementResources = new Set(allocations.values());
      const cleanupErrors = [];
      for (const resource of replacementResources) {
        try { resource.destroy?.(); }
        catch (cleanupError) { cleanupErrors.push(cleanupError); }
      }
      if (cleanupErrors.length) {
        throw new AggregateError([error, ...cleanupErrors],
          "RenderGraph replacement allocation failed and temporary GPU resources could not all be released.");
      }
      throw error;
    }

    // Commit only after all physical allocations have succeeded.
    const previousOwned = this.ownedResources;
    this.physicalResources = resolved;
    this.ownedResources = new Set(allocations.values());
    const replacementOwned = this.ownedResources;
    const releaseErrors = [];
    for (const resource of previousOwned) {
      if (replacementOwned.has(resource)) continue;
      try { resource.destroy?.(); }
      catch (error) { releaseErrors.push(error); }
    }
    if (releaseErrors.length) {
      throw new AggregateError(releaseErrors,
        "RenderGraph replacement was committed, but previous GPU resources could not all be released.");
    }
    return this.physicalResources;
  }

  releaseResources() {
    const errors = [];
    for (const resource of [...this.ownedResources].reverse()) {
      try { resource.destroy?.(); }
      catch (error) { errors.push(error); }
    }
    this.ownedResources.clear();
    this.physicalResources.clear();
    if (errors.length) {
      throw new AggregateError(errors, "One or more RenderGraph GPU resources failed to release.");
    }
  }

  execute(context = {}) {
    this.#assertActive();
    const plan = this.compiled || this.compile();
    this.frame += 1;
    const frameContext = { ...context, graphResources: this.physicalResources };
    for (const pass of plan.passes) {
      pass.execute(frameContext, { frame: this.frame, pass: pass.name, resources: plan.resources, gpuResources: this.physicalResources });
    }
  }

  dispose() {
    if (this.disposed) return;
    let releaseError = null;
    try { this.releaseResources(); }
    catch (error) { releaseError = error; }
    finally {
      this.resources.clear();
      this.passes.length = 0;
      this.compiled = null;
      this.disposed = true;
    }
    if (releaseError) throw releaseError;
  }

  #assertNewResource(name) {
    if (!name || typeof name !== "string" || this.resources.has(name)) throw new Error(`Render resource "${name}" is empty or duplicated.`);
  }

  #assertActive() {
    if (this.disposed) throw new Error("RenderGraph has been disposed.");
  }
}