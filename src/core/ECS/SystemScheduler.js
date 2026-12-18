const DEFAULT_PHASES = Object.freeze(["input", "simulation", "animation", "transform", "pre-render"]);

export class SystemScheduler {
  constructor(phases = DEFAULT_PHASES) {
    this.phaseOrder = new Map(phases.map((phase, index) => [phase, index]));
    this.systems = [];
    this.nextRegistrationId = 1;
  }

  add({ name, phase = "simulation", priority = 0, update, enabled = true }) {
    if (!name || typeof name !== "string") throw new TypeError("ECS systems require a stable name.");
    if (typeof update !== "function") throw new TypeError(`System "${name}" requires an update function.`);
    if (!this.phaseOrder.has(phase)) throw new Error(`Unknown ECS phase "${phase}". Register the phase first.`);
    if (this.systems.some((system) => system.name === name)) throw new Error(`ECS system "${name}" is already registered.`);
    const system = { id: this.nextRegistrationId++, name, phase, priority: Number(priority) || 0, update, enabled: Boolean(enabled) };
    this.systems.push(system);
    this.#sort();
    return system;
  }

  remove(name) {
    const index = this.systems.findIndex((system) => system.name === name);
    if (index < 0) return false;
    this.systems.splice(index, 1);
    return true;
  }

  setEnabled(name, enabled) {
    const system = this.systems.find((entry) => entry.name === name);
    if (!system) throw new Error(`Unknown ECS system "${name}".`);
    system.enabled = Boolean(enabled);
  }

  registerPhase(name, before = null) {
    if (this.phaseOrder.has(name)) throw new Error(`ECS phase "${name}" already exists.`);
    const phases = [...this.phaseOrder.keys()];
    const index = before === null ? phases.length : phases.indexOf(before);
    if (index < 0) throw new Error(`Cannot insert phase before unknown phase "${before}".`);
    phases.splice(index, 0, name);
    this.phaseOrder = new Map(phases.map((phase, order) => [phase, order]));
    this.#sort();
  }

  update(world, deltaTime, elapsedTime = 0) {
    for (const system of this.systems) if (system.enabled) system.update(world, deltaTime, elapsedTime);
  }

  getSystemNames() {
    return this.systems.map(({ name, phase, enabled }) => ({ name, phase, enabled }));
  }

  #sort() {
    this.systems.sort((a, b) =>
      this.phaseOrder.get(a.phase) - this.phaseOrder.get(b.phase) ||
      b.priority - a.priority ||
      a.id - b.id
    );
  }
}