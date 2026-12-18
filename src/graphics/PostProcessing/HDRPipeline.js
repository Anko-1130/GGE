import { ACESFilmicToneMapping, RenderPipeline, SRGBColorSpace } from "three/webgpu";
import { Fn, float, luminance, mrt, output, pass, smoothstep } from "three/tsl";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { createHDRPipelineConfig } from "./HDRPipelineConfig.js";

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

    this.renderPipeline = new RenderPipeline(this.renderer);
    this.renderPipeline.outputColorTransform = true;
    this.renderPipeline.outputNode = outputNode;
    this.renderPipeline.needsUpdate = true;
  }

  setExposure(exposure) {
    if (this.disposed) throw new Error("Cannot update a disposed HDRPipeline.");
    if (!Number.isFinite(exposure) || exposure < 0.01 || exposure > 32) {
      throw new RangeError("HDR exposure must be finite and in [0.01, 32].");
    }
    this.renderer.toneMappingExposure = exposure;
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
