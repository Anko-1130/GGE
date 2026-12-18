import { ACESFilmicToneMapping, RenderPipeline, SRGBColorSpace } from "three/webgpu";
import { pass } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { createHDRPipelineConfig } from "./HDRPipelineConfig.js";

export class HDRPipeline {
  constructor(renderer, scene, camera, options = {}) {
    if (!renderer?.isRenderer || renderer.backend?.isWebGPUBackend !== true) {
      throw new TypeError("HDRPipeline requires an initialized Three.js WebGPU renderer.");
    }
    if (!scene?.isScene || !camera?.isCamera) {
      throw new TypeError("HDRPipeline requires a Three.js Scene and Camera.");
    }

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.config = createHDRPipelineConfig(options);
    this.renderPipeline = null;
    this.scenePass = null;
    this.bloomPass = null;
    this.disposed = false;

    this.#build();
  }

  #build() {
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = this.config.exposure;
    this.renderer.outputColorSpace = SRGBColorSpace;

    this.scenePass = pass(this.scene, this.camera);
    const sceneColor = this.scenePass.getTextureNode("output");

    // Extract and blur highlights while values are still linear HDR. The
    // RenderPipeline applies the renderer's ACES and sRGB transforms once,
    // after the scene and bloom signals have been composited.
    let outputNode = sceneColor;
    if (this.config.bloom.enabled) {
      this.bloomPass = bloom(
        sceneColor,
        this.config.bloom.strength,
        this.config.bloom.radius,
        this.config.bloom.threshold
      );
      outputNode = sceneColor.add(this.bloomPass);
    }

    this.renderPipeline = new RenderPipeline(this.renderer);
    this.renderPipeline.outputColorTransform = true;
    this.renderPipeline.outputNode = outputNode;
    this.renderPipeline.needsUpdate = true;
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
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.disposed = true;
  }
}
