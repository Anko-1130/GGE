import { LinearSRGBColorSpace, NoToneMapping, RenderPipeline } from "three/webgpu";
import { Fn, builtinAOContext, clamp, context, float, luminance, max, mrt, normalView, output, pass, screenUV, vec4 } from "three/tsl";
import { ao } from "three/addons/tsl/display/GTAONode.js";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { createHDRPipelineConfig } from "./HDRPipelineConfig.js";
import { createACES2OutputNode } from "../Color/ACES2OutputNode.js";

const smoothHDRHighPass = Fn(({ input, threshold, smoothWidth }) => {
  const sceneLuminance = max(luminance(input.rgb), float(0));
  const knee = max(smoothWidth, float(1e-4));
  const soft = clamp(sceneLuminance.sub(threshold).add(knee), float(0), knee.mul(2));
  const softContribution = soft.mul(soft).div(knee.mul(4));
  const hardContribution = max(sceneLuminance.sub(threshold), float(0));
  const contribution = clamp(
    max(hardContribution, softContribution).div(max(sceneLuminance, float(1e-6))),
    float(0),
    float(1)
  );
  return vec4(input.rgb.mul(contribution), float(0));
});

export class HDRPipeline {
  constructor(renderer, scene, camera, options = {}, ddgiMaterialBridge = null) {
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
    this.ddgiMaterialBridge = ddgiMaterialBridge;
    this.config = createHDRPipelineConfig(options);
    this.renderPipeline = null;
    this.depthNormalPass = null;
    this.contactShadowPass = null;
    this.scenePass = null;
    this.bloomPass = null;
    this.exposureUniform = null;
    this.aces2Parameters = null;
    this.disposed = false;
    this.#build();
  }

  #build() {
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    // GTAO supplies short-range screen-space contact occlusion. CSM remains the
    // directional shadow system; AO is applied only to indirect lighting.
    this.depthNormalPass = pass(this.scene, this.camera);
    this.depthNormalPass.setMRT(mrt({ output: normalView }));
    this.contactShadowPass = ao(
      this.depthNormalPass.getTextureNode("depth"),
      this.depthNormalPass.getTextureNode("output"),
      this.camera
    );
    this.contactShadowPass.resolutionScale = 0.5;
    this.contactShadowPass.samples.value = 16;
    this.contactShadowPass.radius.value = 0.22;
    this.contactShadowPass.thickness.value = 1;
    this.contactShadowPass.scale.value = 1;

    this.scenePass = pass(this.scene, this.camera);
    this.scenePass.contextNode = context({
      ...builtinAOContext(this.contactShadowPass.getTextureNode().sample(screenUV).r).value,
      getGI: (inputNode, frameContext) =>
        this.ddgiMaterialBridge?.getGI(inputNode, frameContext) ?? inputNode
    });
    this.scenePass.setMRT(mrt({ output, bloomIntensity: float(0) }));
    const sceneColor = this.scenePass.getTextureNode("output");
    const bloomIntensity = this.scenePass.getTextureNode("bloomIntensity");
    let outputNode = sceneColor;

    if (this.config.bloom.enabled) {
      const bloomSource = vec4(sceneColor.rgb.mul(bloomIntensity), float(0));
      this.bloomPass = bloom(
        bloomSource,
        this.config.bloom.strength,
        this.config.bloom.radius,
        this.config.bloom.threshold
      );
      this.bloomPass.highPassFn = smoothHDRHighPass;
      this.bloomPass.smoothWidth.value = this.config.bloom.smoothWidth;
      this.bloomPass.setResolutionScale(this.config.bloom.resolutionScale);
      outputNode = vec4(sceneColor.rgb.add(this.bloomPass.rgb), sceneColor.a);
    }

    const aces2 = createACES2OutputNode(outputNode, {
      target: this.config.target,
      exposure: this.config.exposure
    });
    this.exposureUniform = aces2.exposureUniform;
    this.aces2Parameters = aces2.parameters;
    this.renderPipeline = new RenderPipeline(this.renderer);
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
    // GTAONode r187 owns these resources but does not expose a public dispose().
    this.contactShadowPass?._aoRenderTarget?.dispose();
    this.contactShadowPass?._noiseTexture?.dispose();
    this.contactShadowPass?._material?.dispose();
    this.contactShadowPass?.dispose?.();
    this.depthNormalPass?.dispose?.();
    this.bloomPass?.dispose?.();
    this.renderPipeline = null;
    this.depthNormalPass = null;
    this.contactShadowPass = null;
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