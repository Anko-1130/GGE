import {
  WebGLRenderTarget,
  RGBAFormat,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  NoToneMapping
} from "three";
import { createHDRPipelineConfig } from "../PostProcessing/HDRPipelineConfig.js";
import { ACES2OutputTransformGLSL } from "./ACES2OutputTransformGLSL.js";
import { WebGLSelectiveBloomPass } from "./WebGLSelectiveBloomPass.js";

/**
 * WebGL-native scene-linear HDR render path.
 *
 * The full-resolution RGBA16F scene target is kept separate from auxiliary
 * selective bloom targets. Bloom radiance is recombined before the Academy
 * ACES 2 display transform; it never reduces the main scene resolution.
 */
export class WebGLHDRPipeline {
  constructor(renderer, {
    target = "rec709",
    exposure = 1,
    samples = 4,
    bloom = {}
  } = {}) {
    if (!renderer?.isWebGLRenderer) {
      throw new TypeError("WebGLHDRPipeline requires an initialized WebGLRenderer.");
    }
    if (!Number.isSafeInteger(samples) || samples < 0 || samples > 16) {
      throw new RangeError("WebGL HDR sample count must be an integer in [0, 16].");
    }
    const config = createHDRPipelineConfig({ target, exposure, bloom });
    const gl = renderer.getContext();
    if (!gl.getExtension("EXT_color_buffer_float")) {
      throw new Error(
        "GGE WebGL HDR requires EXT_color_buffer_float for RGBA16F rendering. " +
        "The engine will not silently replace the scene-linear HDR target with an 8-bit target."
      );
    }

    const maximumSamples = Number(gl.getParameter(gl.MAX_SAMPLES)) || 0;
    if (samples > maximumSamples) {
      throw new Error(
        `GGE WebGL HDR requires ${samples} multisamples, but this device exposes only ${maximumSamples}. ` +
        "The renderer will not silently lower the configured antialiasing quality."
      );
    }
    if (samples > 0) {
      if (typeof gl.getInternalformatParameter !== "function" ||
          !Number.isFinite(gl.RENDERBUFFER) ||
          !Number.isFinite(gl.RGBA16F) ||
          !Number.isFinite(gl.SAMPLES)) {
        throw new Error("GGE WebGL HDR cannot verify RGBA16F multisample support on this WebGL2 context.");
      }
      let rgba16fSampleCounts;
      try {
        rgba16fSampleCounts = gl.getInternalformatParameter(
          gl.RENDERBUFFER,
          gl.RGBA16F,
          gl.SAMPLES
        );
      } catch (error) {
        throw new Error("GGE WebGL HDR could not query RGBA16F sample counts: " +
          (error?.message || error), { cause: error });
      }
      const supported = rgba16fSampleCounts && typeof rgba16fSampleCounts[Symbol.iterator] === "function"
        ? [...rgba16fSampleCounts].map(Number)
        : [];
      if (!supported.includes(samples)) {
        throw new Error(
          `GGE WebGL HDR requires ${samples}x RGBA16F MSAA, but this format exposes [${supported.join(",")}]. ` +
          "The renderer will not silently lower the configured antialiasing quality."
        );
      }
    }

    this.renderer = renderer;
    this.config = config;
    this.disposed = false;
    this.target = null;
    this.outputTransform = null;
    this.bloomPass = null;
    this.sampleCount = samples;
    this.previousRendererState = {
      toneMapping: renderer.toneMapping,
      outputColorSpace: renderer.outputColorSpace
    };
    try {
      this.outputTransform = new ACES2OutputTransformGLSL({
        target: config.target,
        exposure: config.exposure
      });
      // Auxiliary bloom targets are allocated only for scenes that actually
      // register selective sources. The editor's clean initial scene does not.
      this.bloomPass = null;
      renderer.toneMapping = NoToneMapping;
      renderer.outputColorSpace = LinearSRGBColorSpace;
      this.#createTarget(1, 1);
    } catch (error) {
      this.target?.dispose();
      this.bloomPass?.dispose();
      this.outputTransform?.dispose();
      renderer.toneMapping = this.previousRendererState.toneMapping;
      renderer.outputColorSpace = this.previousRendererState.outputColorSpace;
      this.target = null;
      this.renderer = null;
      this.disposed = true;
      throw error;
    }
  }

  #createTarget(width, height) {
    const replacement = new WebGLRenderTarget(width, height, {
      format: RGBAFormat,
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      samples: this.sampleCount,
      generateMipmaps: false
    });
    replacement.texture.name = "GGE WebGL Scene Linear HDR RGBA16F";
    replacement.texture.colorSpace = LinearSRGBColorSpace;

    const renderer = this.renderer;
    const previous = renderer.getRenderTarget();
    let status;
    try {
      renderer.setRenderTarget(replacement);
      status = renderer.getContext().checkFramebufferStatus(renderer.getContext().FRAMEBUFFER);
    } catch (error) {
      replacement.dispose();
      renderer.setRenderTarget(previous);
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        "GGE WebGL RGBA16F HDR framebuffer allocation failed: " + detail,
        { cause: error }
      );
    }
    renderer.setRenderTarget(previous);
    if (status !== renderer.getContext().FRAMEBUFFER_COMPLETE) {
      replacement.dispose();
      throw new Error(
        "GGE WebGL RGBA16F HDR framebuffer is incomplete (status 0x" +
        Number(status).toString(16) + ")."
      );
    }

    const old = this.target;
    this.target = replacement;
    old?.dispose();
  }

  setExposure(exposure) {
    this.#assertActive();
    if (!Number.isFinite(exposure) || exposure < 0.01 || exposure > 32) {
      throw new RangeError("HDR exposure must be finite and in [0.01, 32].");
    }
    this.config = Object.freeze({ ...this.config, exposure });
    this.outputTransform.setExposure(exposure);
  }

  resize(width, height) {
    this.#assertActive();
    if (!Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1) {
      throw new RangeError("WebGL HDR dimensions must be positive safe integers.");
    }
    if (this.target.width !== width || this.target.height !== height) {
      this.#createTarget(width, height);
    }
    this.bloomPass?.resize(width, height);
  }

  render(scene, camera, onStage = null) {
    this.#assertActive();
    if (!scene?.isScene || !camera?.isCamera) {
      throw new TypeError("WebGL HDR rendering requires a Three.js Scene and Camera.");
    }
    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(this.target);
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
      onStage?.("HDR scene render");
    } finally {
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }

    // The bloom chain renders the scene a second time and performs three
    // full-screen passes. Skip it exactly when there are no registered
    // selective sources; scenes that use bloom retain the full configured
    // HDR resolution, thresholds and blur quality.
    const hasBloomSources = this.config.bloom.enabled &&
      (scene.userData?.ggeBloomSourceCount || 0) > 0;
    if (hasBloomSources && !this.bloomPass) {
      this.bloomPass = new WebGLSelectiveBloomPass(renderer, this.config.bloom);
      this.bloomPass.resize(
        Math.max(1, renderer.domElement.width),
        Math.max(1, renderer.domElement.height)
      );
    }
    const bloomTexture = hasBloomSources ? this.bloomPass.render(scene, camera) : null;
    if (hasBloomSources) onStage?.("selective bloom passes");
    this.outputTransform.render(renderer, this.target.texture, previousTarget, {
      bloomTexture: bloomTexture || this.outputTransform.blackBloomTexture,
      bloomStrength: bloomTexture ? this.bloomPass.strength : 0
    });
    onStage?.("ACES 2 output transform");
  }

  #assertActive() {
    if (this.disposed) throw new Error("WebGLHDRPipeline has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.target?.dispose();
    this.bloomPass?.dispose();
    this.outputTransform?.dispose();
    this.renderer.toneMapping = this.previousRendererState.toneMapping;
    this.renderer.outputColorSpace = this.previousRendererState.outputColorSpace;
    this.target = null;
    this.renderer = null;
    this.disposed = true;
  }
}
