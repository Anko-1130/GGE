import {
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  NoColorSpace,
  GLSL3,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Mesh,
  WebGLRenderTarget
} from "three";
import { createSSRParameters } from "../Reflections/SSRConfig.js";
import {
  WEBGL_SSR_VERTEX_SHADER,
  WEBGL_SSR_FRAGMENT_SHADER,
  createWebGLSSRUniforms
} from "./WebGLSSRShader.js";

function getTextureDimensions(texture) {
  const image = texture?.image ?? texture?.source?.data;
  return {
    width: image?.width ?? 0,
    height: image?.height ?? 0
  };
}

function createOutputTarget(width, height) {
  const target = new WebGLRenderTarget(width, height, {
    format: RGBAFormat,
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
    samples: 0,
    generateMipmaps: false
  });
  target.texture.name = "GGE WebGL Hierarchical SSR Output RGBA16F";
  target.texture.colorSpace = LinearSRGBColorSpace;
  target.texture.generateMipmaps = false;
  target.texture.flipY = false;
  return target;
}

/**
 * Independent WebGL 2 hierarchical screen-space reflection pass.
 *
 * It consumes the output of WebGLDepthPyramidGenerator and uses native GLSL
 * texelFetch() at explicitly selected mip levels. The depth pyramid is
 * maximum-reduced and remains GPU-resident; no compute shader or CPU readback
 * is involved.
 */
export class WebGLHierarchicalSSRPass {
  constructor(renderer, options = {}) {
    if (!renderer?.isWebGLRenderer) {
      throw new TypeError("WebGLHierarchicalSSRPass requires a WebGLRenderer.");
    }
    if (!renderer.getContext().getExtension("EXT_color_buffer_float")) {
      throw new Error("WebGL SSR requires EXT_color_buffer_float for RGBA16F reflection targets.");
    }
    this.renderer = renderer;
    this.options = createSSRParameters(options);
    this.width = 0;
    this.height = 0;
    this.outputTarget = null;
    this.disposed = false;
    this.initialized = false;
    this.uniforms = null;

    this.material = new ShaderMaterial({
      name: "GGE WebGL Hierarchical SSR / GLSL",
      glslVersion: GLSL3,
      uniforms: {},
      vertexShader: WEBGL_SSR_VERTEX_SHADER,
      fragmentShader: WEBGL_SSR_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      blending: 0
    });
    this.geometry = new PlaneGeometry(2, 2);
    this.scene = new Scene();
    this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  #assertActive() {
    if (this.disposed) throw new Error("WebGLHierarchicalSSRPass has been disposed.");
  }

  #ensureTarget(width, height) {
    if (this.outputTarget && this.width === width && this.height === height) return;
    const replacement = createOutputTarget(width, height);
    const renderer = this.renderer;
    const previous = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(replacement);
      const gl = renderer.getContext();
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(
          "WebGL SSR output framebuffer is incomplete (0x" +
          Number(status).toString(16) + ")."
        );
      }
    } catch (error) {
      replacement.dispose();
      throw error;
    } finally {
      renderer.setRenderTarget(previous);
    }
    const old = this.outputTarget;
    this.outputTarget = replacement;
    this.width = width;
    this.height = height;
    old?.dispose();
  }

  async initialize() {
    this.#assertActive();
    if (this.initialized) return this;
    if (!this.uniforms) {
      throw new Error("Create the WebGL SSR uniforms before compiling its shader.");
    }
    if (typeof this.renderer.compileAsync === "function") {
      await this.renderer.compileAsync(this.scene, this.camera);
    } else {
      this.renderer.compile(this.scene, this.camera);
    }
    this.#assertActive();
    this.initialized = true;
    return this;
  }

  async render({
    depthPyramid,
    sceneColor,
    viewNormals,
    roughness,
    camera,
    width,
    height
  } = {}) {
    this.#assertActive();
    if (!depthPyramid?.isTexture || !sceneColor?.isTexture ||
        !viewNormals?.isTexture || !roughness?.isTexture) {
      throw new TypeError("WebGL SSR requires depth pyramid, scene color, view normals and roughness textures.");
    }
    if (!camera?.isCamera) throw new TypeError("WebGL SSR requires a Three.js camera.");
    const pyramidDimensions = getTextureDimensions(depthPyramid);
    width ??= pyramidDimensions.width;
    height ??= pyramidDimensions.height;
    if (!Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1) {
      throw new RangeError("WebGL SSR requires explicit positive source dimensions.");
    }
    for (const [name, texture] of Object.entries({ sceneColor, viewNormals, roughness })) {
      const dimensions = getTextureDimensions(texture);
      if (dimensions.width !== width || dimensions.height !== height) {
        throw new RangeError(
          `WebGL SSR ${name} dimensions ${dimensions.width}x${dimensions.height} do not match ${width}x${height}.`
        );
      }
    }
    const mipLevelCount = depthPyramid.mipLevelCount;
    if (!Number.isSafeInteger(mipLevelCount) || mipLevelCount < 1) {
      throw new TypeError("WebGL SSR depth pyramid must expose a valid mipLevelCount.");
    }
    const expectedMipCount = Math.floor(Math.log2(Math.max(width, height))) + 1;
    if (mipLevelCount !== expectedMipCount) {
      throw new RangeError("WebGL SSR depth pyramid mip count does not match its source dimensions.");
    }
    const maxTextureSize = Number(this.renderer.getContext().getParameter(
      this.renderer.getContext().MAX_TEXTURE_SIZE
    )) || 0;
    if (width > maxTextureSize || height > maxTextureSize) {
      throw new RangeError("WebGL SSR dimensions exceed MAX_TEXTURE_SIZE.");
    }
    this.#ensureTarget(width, height);
    if (!this.uniforms) {
      this.uniforms = createWebGLSSRUniforms({
        depthPyramid,
        sceneColor,
        viewNormals,
        roughness,
        camera,
        width,
        height,
        mipLevelCount,
        options: this.options
      });
      this.material.uniforms = this.uniforms;
    } else {
      camera.updateProjectionMatrix();
      this.uniforms.tDepthPyramid.value = depthPyramid;
      this.uniforms.tSceneColor.value = sceneColor;
      this.uniforms.tViewNormals.value = viewNormals;
      this.uniforms.tRoughness.value = roughness;
      this.uniforms.uInverseProjection.value.copy(camera.projectionMatrixInverse);
      this.uniforms.uProjection.value.copy(camera.projectionMatrix);
      this.uniforms.uResolution.value[0] = width;
      this.uniforms.uResolution.value[1] = height;
      this.uniforms.uResolution.value[2] = mipLevelCount;
    }
    await this.initialize();
    this.material.uniformsNeedUpdate = true;

    const renderer = this.renderer;
    const previous = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(this.outputTarget);
      renderer.clear(true, false, false);
      renderer.render(this.scene, this.camera);
    } finally {
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previous);
    }
    return this.outputTarget.texture;
  }

  get outputTexture() {
    this.#assertActive();
    return this.outputTarget?.texture ?? null;
  }

  dispose() {
    if (this.disposed) return;
    this.outputTarget?.dispose();
    this.material.dispose();
    this.geometry.dispose();
    this.scene.clear();
    this.renderer = null;
    this.outputTarget = null;
    this.uniforms = null;
    this.initialized = false;
    this.disposed = true;
  }
}
