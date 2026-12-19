import {
  WebGLRenderTarget,
  RGBAFormat,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  NoToneMapping
} from "three";
import { ACES2OutputTransformGLSL } from "./ACES2OutputTransformGLSL.js";

/**
 * WebGL-native scene-linear HDR render path.
 *
 * This pipeline owns an RGBA16F scene target and resolves it through the GLSL
 * Academy ACES 2 output transform. It refuses an 8-bit substitute when the
 * required floating-point color-buffer capability is not available.
 */
export class WebGLHDRPipeline {
  constructor(renderer, {
    target = "rec709",
    exposure = 1,
    samples = 4
  } = {}) {
    if (!renderer?.isWebGLRenderer) {
      throw new TypeError("WebGLHDRPipeline requires an initialized WebGLRenderer.");
    }
    if (!Number.isSafeInteger(samples) || samples < 0 || samples > 16) {
      throw new RangeError("WebGL HDR sample count must be an integer in [0, 16].");
    }
    const gl = renderer.getContext();
    const floatColorBuffer = gl.getExtension("EXT_color_buffer_float");
    if (!floatColorBuffer) {
      throw new Error(
        "GGE WebGL HDR requires EXT_color_buffer_float for RGBA16F rendering. " +
        "The engine will not silently replace the scene-linear HDR target with an 8-bit target."
      );
    }

    this.renderer = renderer;
    this.disposed = false;
    this.target = null;
    this.outputTransform = new ACES2OutputTransformGLSL({ target, exposure });
    this.previousRendererState = {
      toneMapping: renderer.toneMapping,
      outputColorSpace: renderer.outputColorSpace
    };
    renderer.toneMapping = NoToneMapping;
    renderer.outputColorSpace = LinearSRGBColorSpace;
    this.sampleCount = Math.min(samples, Number(gl.getParameter(gl.MAX_SAMPLES)) || 0);
    this.#createTarget(1, 1);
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
      throw new Error("GGE WebGL RGBA16F HDR framebuffer allocation failed.", { cause: error });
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
    this.outputTransform.setExposure(exposure);
  }

  resize(width, height) {
    this.#assertActive();
    if (!Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1) {
      throw new RangeError("WebGL HDR dimensions must be positive safe integers.");
    }
    if (this.target.width === width && this.target.height === height) return;
    this.#createTarget(width, height);
  }

  render(scene, camera) {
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
    } finally {
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }

    this.outputTransform.render(renderer, this.target.texture, previousTarget);
  }

  #assertActive() {
    if (this.disposed) throw new Error("WebGLHDRPipeline has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.target?.dispose();
    this.outputTransform.dispose();
    this.renderer.toneMapping = this.previousRendererState.toneMapping;
    this.renderer.outputColorSpace = this.previousRendererState.outputColorSpace;
    this.target = null;
    this.renderer = null;
    this.disposed = true;
  }
}
