import shaderSource from "./ACES2OutputTransform.wgsl?raw";
import {
  generateACES2TargetParameters,
  packACES2WGSLTables
} from "./ACES2Parameters.js";

const BUFFER_USAGE = globalThis.GPUBufferUsage;
const TEXTURE_USAGE = globalThis.GPUTextureUsage;

function writeMat3(target, offset, values) {
  if (!Array.isArray(values) || values.length !== 9) throw new TypeError("ACES 2 matrix must contain 9 values.");
  for (let column = 0; column < 3; column += 1) {
    for (let row = 0; row < 3; row += 1) {
      target[offset + column * 4 + row] = values[column * 3 + row];
    }
  }
}

function writeJMh(target, offset, params) {
  writeMat3(target, offset, params.rgbToCam);
  writeMat3(target, offset + 12, params.camToRgb);
  writeMat3(target, offset + 24, params.coneToAab);
  writeMat3(target, offset + 36, params.aabToCone);
  target[offset + 48] = params.fln;
  target[offset + 49] = params.cz;
  target[offset + 50] = params.invCz;
  target[offset + 51] = params.awJ;
}

function createUniformData(parameters, width, height, inputIsAP1) {
  const buffer = new ArrayBuffer(688);
  const f32 = new Float32Array(buffer);
  const u32 = new Uint32Array(buffer);
  writeMat3(f32, 0, parameters.matrices.ap0ToAp1);
  writeMat3(f32, 12, parameters.matrices.ap1ToAp0);
  writeJMh(f32, 24, parameters.jmh.input);
  writeJMh(f32, 76, parameters.jmh.limit);
  writeMat3(f32, 128, parameters.matrices.displayRgbFromLimitRgb);

  f32[140] = parameters.target.peakLuminance;
  f32[141] = 100;
  u32[142] = parameters.target.eotf === "PQ" ? 1 : 0;
  // Matching limit and encoding primaries: Academy scale_white is false.\n  u32[143] = 0;
  u32[144] = width;
  u32[145] = height;
  u32[146] = inputIsAP1 ? 1 : 0;

  const ts = parameters.toneScale;
  const values = [
    ts.n, ts.nr, ts.g, ts.t1, ts.ct, ts.s2, ts.u2, ts.m2,
    ts.forwardLimit, parameters.limitJMax, parameters.modelGammaInv,
    parameters.chroma.sat, parameters.chroma.satThr, parameters.chroma.compr,
    parameters.chroma.chromaScale, parameters.gamut.midJ,
    parameters.gamut.focusDist, parameters.gamut.lowerHullGammaInv
  ];
  f32.set(values, 152);
  return new Uint8Array(buffer);
}

function createStorageBuffer(device, label, data) {
  const buffer = device.createBuffer({
    label,
    size: Math.max(16, Math.ceil(data.byteLength / 16) * 16),
    usage: BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST
  });
  device.queue.writeBuffer(buffer, 0, data);
  return buffer;
}

export class ACES2OutputTransform {
  static async create(device, target = "rec709") {
    if (!device?.createComputePipelineAsync || !device?.createBindGroup) {
      throw new TypeError("ACES2OutputTransform requires a WebGPU GPUDevice.");
    }
    const transform = new ACES2OutputTransform(device, target);
    await transform.initialize();
    return transform;
  }

  constructor(device, target) {
    this.device = device;
    this.target = target;
    this.parameters = generateACES2TargetParameters(target);
    this.tables = packACES2WGSLTables(this.parameters);
    this.shaderModule = null;
    this.pipeline = null;
    this.uniformBuffer = null;
    this.gamutBuffer = null;
    this.reachBuffer = null;
    this.outputTexture = null;
    this.outputSize = [0, 0];
    this.disposed = false;
  }

  async initialize() {
    if (this.disposed) throw new Error("Cannot initialize a disposed ACES2OutputTransform.");
    this.shaderModule = this.device.createShaderModule({
      label: `GGE ACES 2 Output Transform / ${this.parameters.target.name}`,
      code: shaderSource
    });
    const compilation = await this.shaderModule.getCompilationInfo();
    const errors = compilation.messages.filter(message => message.type === "error");
    if (errors.length) {
      throw new Error(`ACES 2 WGSL compilation failed: ${errors.map(x => x.message).join("; ")}`);
    }
    this.pipeline = await this.device.createComputePipelineAsync({
      label: `GGE ACES 2 Output Transform / ${this.parameters.target.name}`,
      layout: "auto",
      compute: { module: this.shaderModule, entryPoint: "aces2Output" }
    });
    this.uniformBuffer = this.device.createBuffer({
      label: "GGE ACES 2 Output Uniforms",
      size: 688,
      usage: BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST
    });
    const gamutData = new Float32Array(this.tables.gamutTable.length * 8);
    this.tables.gamutTable.forEach((entry, i) => {
      gamutData.set(entry.cusp, i * 8);
      gamutData.set(entry.reach, i * 8 + 4);
    });
    this.gamutBuffer = createStorageBuffer(this.device, "GGE ACES 2 Gamut Cusp and Upper Hull Table", gamutData);
    this.reachBuffer = createStorageBuffer(this.device, "GGE ACES 2 Reach-M Table", this.tables.reachTable);
    return this;
  }

  #ensureOutputTexture(width, height) {
    if (this.outputTexture && this.outputSize[0] === width && this.outputSize[1] === height) return;
    this.outputTexture?.destroy();
    this.outputTexture = this.device.createTexture({
      label: "GGE ACES 2 Display-Encoded Output",
      size: { width, height, depthOrArrayLayers: 1 },
      format: "rgba16float",
      usage: TEXTURE_USAGE.STORAGE_BINDING | TEXTURE_USAGE.TEXTURE_BINDING | TEXTURE_USAGE.COPY_SRC
    });
    this.outputSize = [width, height];
  }

  dispatch(inputTexture, width, height, { inputIsAP1 = true } = {}) {
    if (this.disposed || !this.pipeline) throw new Error("ACES2OutputTransform is not initialized.");
    if (!inputTexture?.createView || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new TypeError("ACES 2 dispatch requires a GPU input texture and positive integer dimensions.");
    }
    this.#ensureOutputTexture(width, height);
    const uniforms = createUniformData(this.parameters, width, height, inputIsAP1);
    this.device.queue.writeBuffer(this.uniformBuffer, 0, uniforms);
    const bindGroup = this.device.createBindGroup({
      label: "GGE ACES 2 Output Bind Group",
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: inputTexture.createView() },
        { binding: 1, resource: this.outputTexture.createView() },
        { binding: 2, resource: { buffer: this.uniformBuffer } },
        { binding: 3, resource: { buffer: this.gamutBuffer } },
        { binding: 4, resource: { buffer: this.reachBuffer } }
      ]
    });
    const encoder = this.device.createCommandEncoder({ label: "GGE ACES 2 Output Dispatch" });
    const pass = encoder.beginComputePass({ label: "ACES 2 Output Transform" });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8), 1);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return this.outputTexture;
  }

  dispose() {
    if (this.disposed) return;
    this.outputTexture?.destroy();
    this.uniformBuffer?.destroy();
    this.gamutBuffer?.destroy();
    this.reachBuffer?.destroy();
    this.outputTexture = null;
    this.uniformBuffer = null;
    this.gamutBuffer = null;
    this.reachBuffer = null;
    this.pipeline = null;
    this.shaderModule = null;
    this.device = null;
    this.disposed = true;
  }
}
