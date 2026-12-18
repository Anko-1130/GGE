import { LinearSRGBColorSpace, NoToneMapping, RenderPipeline } from "three/webgpu";
import { Fn, float, luminance, mrt, output, pass, smoothstep } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { createHDRPipelineConfig } from "./HDRPipelineConfig.js";
import { createACES2OutputNode } from "../Color/ACES2OutputNode.js";

const smoothHDRHighPass = Fn(({ input, threshold, smoothWidth }) => {
  const sceneLuminance = luminance(input.rgb);
  const contribution = smoothstep(
    threshold,
    threshold.add(smoothWidth),
    sceneLuminance
  );
  return input.mul(contribution);
});

export class HDRPipeline {
  constructor(renderer, scene, camera, options = {}) {
    if (!renderer?.isRenderer || renderer.backend?.isWebGPUBackend !== true) {
      throw new TypeError("HDRPipeline requires an initialized Three.js WebGPU renderer.");
    }
    if (!scene?.isScene || !camera?.isCamera) {
      throw new TypeError("HDRPipeline requires a Three.js Scene and Camera.");
    }

    this.renderer = renderer;
    this.previousRendererSettings = {
      toneMapping: renderer.toneMapping,
      toneMappingExposure: renderer.toneMappingExposure,
      outputColorSpace: renderer.outputColorSpace
    };
    this.scene = scene;
    this.camera = camera;
    this.config = createHDRPipelineConfig(options);
    this.renderPipeline = null;
    this.scenePass = null;
    this.bloomPass = null;
    this.exposureUniform = null;
    this.aces2Parameters = null;
    this.disposed = false;

    this.#build();
  }

  #build() {
    // ACES 2 is the only final rendering transform. Three.js must leave the
    // scene-linear signal untouched before the custom output node.
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.outputColorSpace = LinearSRGBColorSpace;

    this.scenePass = pass(this.scene, this.camera);
    this.scenePass.setMRT(mrt({
      output,
      bloomIntensity: float(0)
    }));

    const sceneColor = this.scenePass.getTextureNode("output");
    const bloomIntensity = this.scenePass.getTextureNode("bloomIntensity");

    // Per-material MRT masks keep ordinary bright surfaces from blooming.
    // Only materials that explicitly write bloomIntensity contribute.
    let outputNode = sceneColor;
    if (this.config.bloom.enabled) {
      const bloomSource = sceneColor.mul(bloomIntensity);
      this.bloomPass = bloom(
        bloomSource,
        this.config.bloom.strength,
        this.config.bloom.radius,
        this.config.bloom.threshold
      );
      this.bloomPass.highPassFn = smoothHDRHighPass;
      this.bloomPass.smoothWidth.value = this.config.bloom.smoothWidth;
      this.bloomPass.setResolutionScale(this.config.bloom.resolutionScale);
      outputNode = sceneColor.add(this.bloomPass);
    }

    const aces2 = createACES2OutputNode(outputNode, {
      target: this.config.target,
      exposure: this.config.exposure
    });
    this.exposureUniform = aces2.exposureUniform;
    this.aces2Parameters = aces2.parameters;

    this.renderPipeline = new RenderPipeline(this.renderer);
    // The node performs ACES 2 and the selected display encoding. Disabling
    // RenderOutput prevents a second tone map or transfer function.
    this.renderPipeline.outputColorTransform = false;
    this.renderPipeline.outputNode = aces2.outputNode;
    this.renderPipeline.needsUpdate = true;
  }

  setExposure(exposure) {
    if (this.disposed) throw new Error("Cannot update a disposed HDRPipeline.");
    if (!Number.isFinite(exposure) || exposure < 0.01 || exposure > 32) {
      throw new RangeError("HDR exposure must be finite and in [0.01, 32].");
    }
    if (!this.exposureUniform) throw new Error("ACES 2 exposure uniform is unavailable.");
    this.exposureUniform.value = exposure;
  }

  render() {
    if (this.disposed) throw new Error("Cannot render a disposed HDRPipeline.");
    this.renderPipeline.render();
  }

  dispose() {
    if (this.disposed) return;
    this.renderPipeline?.dispose();
    this.bloomPass?.dispose?.();
    this.renderPipeline = null;
    this.scenePass = null;
    this.bloomPass = null;
    this.exposureUniform = null;
    this.aces2Parameters = null;
    if (this.renderer && this.previousRendererSettings) {
      this.renderer.toneMapping = this.previousRendererSettings.toneMapping;
      this.renderer.toneMappingExposure = this.previousRendererSettings.toneMappingExposure;
      this.renderer.outputColorSpace = this.previousRendererSettings.outputColorSpace;
    }
    this.previousRendererSettings = null;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.disposed = true;
  }
}
