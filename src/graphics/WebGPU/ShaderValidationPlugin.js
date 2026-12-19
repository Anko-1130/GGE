import visibilityCull from "../../shaders/visibility-cull.wgsl?raw";
import visibilityCompact from "../../shaders/visibility-compact.wgsl?raw";
import clusteredLightBinning from "../../shaders/clustered-light-binning.wgsl?raw";
import shIrradiance from "../../shaders/sh-irradiance.wgsl?raw";
import vegetationWind from "../../shaders/vegetation-wind.wgsl?raw";
import depthPyramidInit from "../../shaders/depth-pyramid-init.wgsl?raw";
import depthPyramidReduce from "../../shaders/depth-pyramid-reduce.wgsl?raw";
import taaResolve from "../../shaders/taa-resolve.wgsl?raw";
import ssrHiZ from "../../shaders/ssr-hiz.wgsl?raw";
import vsmBlur from "../../shaders/vsm-blur.wgsl?raw";
import hizOcclusion from "../../shaders/hiz-occlusion-cull.wgsl?raw";
import atmosphereTransmittance from "../../shaders/atmosphere-transmittance.wgsl?raw";
import atmosphereSkyView from "../../shaders/atmosphere-sky-view.wgsl?raw";
import ddgiUpdate from "../GI/DDGIUpdate.wgsl?raw";
import atmosphereMultiScattering from "../../shaders/atmosphere-multi-scattering.wgsl?raw";
import restirReservoir from "../../shaders/restir-reservoir.wgsl?raw";
import froxelIntegrate from "../../shaders/froxel-integrate.wgsl?raw";
import bvhRayQuery from "../../shaders/bvh-ray-query.wgsl?raw";
import sdfRayMarch from "../../shaders/sdf-ray-march.wgsl?raw";
import physicalDepthOfField from "../../shaders/physical-depth-of-field.wgsl?raw";
import physicalDiffraction from "../../shaders/physical-diffraction.wgsl?raw";
import froxelLightInjection from "../../shaders/froxel-light-injection.wgsl?raw";

const SHADER_SOURCES = Object.freeze([
  ["visibility-cull", visibilityCull],
  ["visibility-compact", visibilityCompact],
  ["clustered-light-binning", clusteredLightBinning],
  ["sh-irradiance", shIrradiance],
  ["vegetation-wind", vegetationWind],
  ["depth-pyramid-init", depthPyramidInit],
  ["depth-pyramid-reduce", depthPyramidReduce],
  ["taa-resolve", taaResolve],
  ["ssr-hiz", ssrHiZ],
  ["vsm-blur", vsmBlur],
  ["hiz-occlusion-cull", hizOcclusion],
  ["atmosphere-transmittance", atmosphereTransmittance],
  ["atmosphere-sky-view", atmosphereSkyView],
  ["ddgi-update", ddgiUpdate],
  ["atmosphere-multi-scattering", atmosphereMultiScattering],
  ["restir-reservoir", restirReservoir],
  ["froxel-integrate", froxelIntegrate],
  ["bvh-ray-query", bvhRayQuery],
  ["sdf-ray-march", sdfRayMarch],
  ["physical-depth-of-field", physicalDepthOfField],
  ["physical-diffraction", physicalDiffraction],
  ["froxel-light-injection", froxelLightInjection]
]);

const PIPELINE_ENTRY_POINTS = Object.freeze([
  ["vegetation-wind", "main"],
  ["depth-pyramid-init", "main"],
  ["depth-pyramid-reduce", "main"],
  ["taa-resolve", "main"],
  ["ssr-hiz", "main"],
  ["vsm-blur", "blurHorizontal"],
  ["vsm-blur", "blurVertical"],
  ["hiz-occlusion-cull", "main"],
  ["atmosphere-transmittance", "main"],
  ["atmosphere-sky-view", "main"],
  ["ddgi-update", "updateProbe"],
  ["atmosphere-multi-scattering", "main"],
  ["restir-reservoir", "main"],
  ["froxel-integrate", "main"],
  ["bvh-ray-query", "main"],
  ["sdf-ray-march", "main"],
  ["physical-depth-of-field", "main"],
  ["physical-diffraction", "main"],
  ["froxel-light-injection", "main"]
]);

export class ShaderValidationPlugin {
  constructor() {
    this.name = "wgsl-shader-validation";
    this.dependencies = ["gpu-clustered-lighting-validation"];
    this.modules = [];
    this.pipelines = [];
    this.validationResult = null;
  }

  async initialize({ engine, device }) {
    const moduleByName = new Map();
    const results = await Promise.all(SHADER_SOURCES.map(async ([name, code]) => {
      const module = device.createShaderModule({ label: `GGE WGSL / ${name}`, code });
      this.modules.push(module);
      moduleByName.set(name, module);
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

    const pipelineResults = await Promise.all(PIPELINE_ENTRY_POINTS.map(async ([name, entryPoint]) => {
      const module = moduleByName.get(name);
      const pipeline = await device.createComputePipelineAsync({
        label: `GGE Pipeline Warmup / ${name}`,
        layout: "auto",
        compute: { module, entryPoint }
      });
      this.pipelines.push(pipeline);
      return name;
    }));

    const warnings = results.flatMap(({ name, warnings }) =>
      warnings.map((warning) => ({ shader: name, message: warning.message }))
    );
    this.validationResult = Object.freeze({
      passed: true,
      shaderCount: results.length,
      computePipelineCount: pipelineResults.length + 5,
      warningCount: warnings.length,
      warnings: Object.freeze(warnings)
    });
    engine.shaderValidation = this.validationResult;
  }

  dispose({ engine }) {
    this.modules.length = 0;
    this.pipelines.length = 0;
    engine.shaderValidation = null;
  }
}