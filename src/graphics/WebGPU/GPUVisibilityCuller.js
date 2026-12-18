import { Frustum, Matrix4 } from "three/webgpu";
import visibilityShader from "../../shaders/visibility-cull.wgsl?raw";

const WORKGROUP_SIZE = 64;

export class GPUVisibilityCuller {
  constructor(device) {
    if (!device) throw new TypeError("GPUVisibilityCuller requires a GPUDevice.");
    this.device = device;
    this.pipeline = null;
    this.sphereBuffer = null;
    this.visibilityBuffer = null;
    this.frustumBuffer = null;
    this.bindGroup = null;
    this.capacity = 0;
    this.activeCount = 0;
    this.disposed = false;
  }

  async initialize() {
    this.#assertActive();
    if (this.pipeline) return this;
    const module = this.device.createShaderModule({ label: "GGE Sphere Frustum Culling", code: visibilityShader });
    this.pipeline = await this.device.createComputePipelineAsync({
      label: "GGE Sphere Frustum Culling Pipeline",
      layout: "auto",
      compute: { module, entryPoint: "main" }
    });
    return this;
  }

  async cull(spheres, planes) {
    this.#assertActive();
    await this.initialize();
    if (!(spheres instanceof Float32Array) || spheres.length % 4 !== 0) {
      throw new TypeError("Spheres must be Float32Array data in [x, y, z, radius] records.");
    }
    if (!(planes instanceof Float32Array) || planes.length !== 24) {
      throw new TypeError("Frustum planes must contain six vec4 values.");
    }
    const count = spheres.length / 4;
    if (count === 0) {
      this.activeCount = 0;
      return { count: 0, visibilityBuffer: null };
    }
    if (!spheres.every(Number.isFinite) || !planes.every(Number.isFinite)) {
      throw new TypeError("Culling input contains non-finite values.");
    }
    for (let index = 3; index < spheres.length; index += 4) {
      if (spheres[index] < 0) throw new RangeError("Bounding sphere radius cannot be negative.");
    }
    if (Math.ceil(count / WORKGROUP_SIZE) > this.device.limits.maxComputeWorkgroupsPerDimension) {
      throw new RangeError("Culling dispatch exceeds maxComputeWorkgroupsPerDimension.");
    }
    this.#ensureCapacity(count);

    this.device.queue.writeBuffer(this.sphereBuffer, 0, spheres);
    const uniformData = new ArrayBuffer(112);
    new Uint32Array(uniformData, 0, 4).set([count, 0, 0, 0]);
    new Float32Array(uniformData, 16, 24).set(planes);
    this.device.queue.writeBuffer(this.frustumBuffer, 0, uniformData);

    const encoder = this.device.createCommandEncoder({ label: "GGE Visibility Culling" });
    const pass = encoder.beginComputePass({ label: "Sphere Frustum Test" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.dispatchWorkgroups(Math.ceil(count / WORKGROUP_SIZE));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    this.activeCount = count;
    return { count, visibilityBuffer: this.visibilityBuffer };
  }

  async readVisibility(count) {
    this.#assertActive();
    if (!Number.isInteger(count) || count < 0 || count > this.activeCount) {
      throw new RangeError("Visibility readback count exceeds the most recent culling result.");
    }
    if (count === 0) return new Uint32Array();
    if (!this.visibilityBuffer) throw new Error("Run cull() before requesting visibility readback.");
    const byteLength = count * Uint32Array.BYTES_PER_ELEMENT;
    const staging = this.device.createBuffer({
      label: "GGE Visibility Readback",
      size: byteLength,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.visibilityBuffer, 0, staging, 0, byteLength);
    this.device.queue.submit([encoder.finish()]);
    try {
      await staging.mapAsync(GPUMapMode.READ);
      return new Uint32Array(staging.getMappedRange().slice(0));
    } finally {
      if (staging.mapState === "mapped") staging.unmap();
      staging.destroy();
    }
  }

  #ensureCapacity(count) {
    if (count <= this.capacity) return;
    this.#destroyBuffers();
    this.capacity = 2 ** Math.ceil(Math.log2(count));
    const storageLimit = Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize);
    if (this.capacity * 16 > storageLimit || this.capacity * 4 > storageLimit) {
      this.capacity = 0;
      throw new RangeError("Culling buffers exceed the active GPU storage limit.");
    }
    this.sphereBuffer = this.device.createBuffer({
      label: "GGE Bounding Spheres",
      size: this.capacity * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    this.visibilityBuffer = this.device.createBuffer({
      label: "GGE Visibility Flags",
      size: this.capacity * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    });
    this.frustumBuffer = this.device.createBuffer({
      label: "GGE Camera Frustum Planes",
      size: 112,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.bindGroup = this.device.createBindGroup({
      label: "GGE Culling Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.sphereBuffer } },
        { binding: 1, resource: { buffer: this.visibilityBuffer } },
        { binding: 2, resource: { buffer: this.frustumBuffer } }
      ]
    });
  }

  #destroyBuffers() {
    this.sphereBuffer?.destroy();
    this.visibilityBuffer?.destroy();
    this.frustumBuffer?.destroy();
    this.sphereBuffer = null;
    this.visibilityBuffer = null;
    this.frustumBuffer = null;
    this.bindGroup = null;
    this.activeCount = 0;
  }

  #assertActive() {
    if (this.disposed) throw new Error("GPUVisibilityCuller has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.#destroyBuffers();
    this.pipeline = null;
    this.disposed = true;
  }
}

export function extractFrustumPlanes(camera) {
  if (!camera?.isCamera) throw new TypeError("Frustum extraction requires a Three.js Camera.");
  camera.updateMatrixWorld(true);
  const viewProjection = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const frustum = new Frustum().setFromProjectionMatrix(viewProjection, camera.coordinateSystem);
  const data = new Float32Array(24);
  frustum.planes.forEach((plane, index) => {
    const offset = index * 4;
    data[offset] = plane.normal.x;
    data[offset + 1] = plane.normal.y;
    data[offset + 2] = plane.normal.z;
    data[offset + 3] = plane.constant;
  });
  return data;
}