export class TemporalCameraJitter {
  constructor(history) {
    if (!history || typeof history.beginFrame !== "function" || typeof history.invalidate !== "function") {
      throw new TypeError("TemporalCameraJitter requires a TemporalHistory instance.");
    }
    this.history = history;
    this.camera = null;
    this.activeCamera = null;
    this.savedProjection = null;
    this.lastBaseProjection = null;
    this.activeState = null;
  }

  beginFrame(camera, width, height) {
    if (this.activeCamera) throw new Error("End the active temporal camera frame before beginning another.");
    if (!camera?.isCamera || !camera.projectionMatrix || !camera.projectionMatrixInverse) {
      throw new TypeError("Temporal jitter requires a Three.js Camera.");
    }

    const baseProjection = camera.projectionMatrix.clone();
    const cameraChanged = this.camera !== camera;
    const projectionChanged = this.lastBaseProjection && !this.lastBaseProjection.equals(baseProjection);
    if (cameraChanged || projectionChanged) this.history.invalidate();

    const state = this.history.beginFrame(width, height, camera.uuid || camera.id);
    const elements = baseProjection.elements;
    camera.projectionMatrix.copy(baseProjection);
    camera.projectionMatrix.elements[8] = elements[8] - state.jitter[0] * 2;
    camera.projectionMatrix.elements[9] = elements[9] + state.jitter[1] * 2;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

    this.camera = camera;
    this.activeCamera = camera;
    this.savedProjection = baseProjection;
    this.lastBaseProjection = baseProjection.clone();
    this.activeState = state;
    return state;
  }

  endFrame() {
    if (!this.activeCamera) throw new Error("No temporal camera frame is active.");
    this.activeCamera.projectionMatrix.copy(this.savedProjection);
    this.activeCamera.projectionMatrixInverse.copy(this.savedProjection).invert();
    const state = this.activeState;
    this.activeCamera = null;
    this.savedProjection = null;
    this.activeState = null;
    return state;
  }

  commitHistory() {
    this.history.commit();
  }

  invalidate() {
    if (this.activeCamera) this.endFrame();
    this.history.invalidate();
    this.camera = null;
    this.lastBaseProjection = null;
  }
}

export class TemporalViewProjectionHistory {
  constructor() {
    this.cameraKey = null;
    this.width = 0;
    this.height = 0;
    this.previous = null;
  }

  capture(camera, width, height) {
    if (!camera?.isCamera) throw new TypeError("View-projection capture requires a Three.js Camera.");
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new RangeError("View-projection dimensions must be positive integers.");
    }

    camera.updateMatrixWorld(true);
    const key = camera.uuid || camera.id;
    const compatible = this.previous && this.cameraKey === key && this.width === width && this.height === height;
    const current = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);
    const previous = compatible ? this.previous.clone() : current.clone();

    this.cameraKey = key;
    this.width = width;
    this.height = height;
    this.previous = current.clone();

    return Object.freeze({
      current,
      previous,
      historyValid: Boolean(compatible)
    });
  }

  reset() {
    this.cameraKey = null;
    this.width = 0;
    this.height = 0;
    this.previous = null;
  }
}