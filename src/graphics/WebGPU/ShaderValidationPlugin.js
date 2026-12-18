import visibilityCull from "../../shaders/visibility-cull.wgsl?raw";
import visibilityCompact from "../../shaders/visibility-compact.wgsl?raw";
import clusteredLightBinning from "../../shaders/clustered-light-binning.wgsl?raw";
import shIrradiance from "../../shaders/sh-irradiance.wgsl?raw";
import vegetationWind from "../../shaders/vegetation-wind.wgsl?raw";
import depthPyramidInit from "../../shaders/depth-pyramid-init.wgsl?raw";
import depthPyramidReduce from "../../shaders/depth-pyramid-reduce.wgsl?raw";
import taaResolve from "../../shaders/taa-resolve.wgsl?raw";
import ssrHiZ from "../../shaders/ssr-hiz.wgsl?raw";

const SHADER_SOURCES = Object.freeze([
  ["visibility-cull", visibilityCull],
  ["visibility-compact", visibilityCompact],
  ["clustered-light-binning", clusteredLightBinning],
  ["sh-irradiance", shIrradiance],
  ["vegetation-wind", vegetationWind],
  ["depth-pyramid-init", depthPyramidInit],
  ["depth-pyramid-reduce", depthPyramidReduce],
  ["taa-resolve", taaResolve],
  ["ssr-hiz", ssrHiZ]
]);

export class ShaderValidationPlugin {
  constructor() {
    this.name = "wgsl-shader-validation";
    this.dependencies = ["gpu-clustered-lighting-validation"];
    this.modules = [];
    this.validationResult = null;
  }

  async initialize({ engine, device }) {
    const results = await Promise.all(SHADER_SOURCES.map(async ([name, code]) => {
      const module = device.createShaderModule({ label: `GGE WGSL / ${name}`, code });
      this.modules.push(module);
      if (typeof module.getCompilationInfo !== "function") {
        throw new Error("This WebGPU implementation does not expose shader compilation diagnostics.");
      }
      const info = await module.getCompilationInfo();
      const errors = info.messages.filter((message) => message.type === "error");
      const warnings = info.messages.filter((message) => message.type === "warning");
      return { name, errors, warnings };
    }));

    const failures = results.filter((result) => result.errors.length > 0);
    if (failures.length > 0) {
      const details = failures.map(({ name, errors }) =>
        `${name}: ${errors.map((error) => error.message).join("; ")}`
      ).join("\n");
      throw new Error(`WGSL validation failed:\n${details}`);
    }

    const warnings = results.flatMap(({ name, warnings }) =>
      warnings.map((warning) => ({ shader: name, message: warning.message }))
    );
    this.validationResult = Object.freeze({
      passed: true,
      shaderCount: results.length,
      warningCount: warnings.length,
      warnings: Object.freeze(warnings)
    });
    engine.shaderValidation = this.validationResult;
  }

  dispose({ engine }) {
    this.modules.length = 0;
    engine.shaderValidation = null;
  }
}