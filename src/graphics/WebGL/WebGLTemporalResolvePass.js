import {
  GLSL3,
  LinearFilter,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Mesh,
  WebGLRenderTarget,
  HalfFloatType
} from "three";

export const WEBGL_TAA_VERTEX_SHADER = `in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export const WEBGL_TAA_FRAGMENT_SHADER = `precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tCurrentColor;
uniform sampler2D tHistoryColor;
uniform sampler2D tMotionVectors;
uniform int uHistoryValid;
uniform float uHistoryWeight;

void main() {
  ivec2 size = textureSize(tCurrentColor, 0);
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec4 current = texelFetch(tCurrentColor, pixel, 0);
  vec3 neighborhoodMin = current.rgb;
  vec3 neighborhoodMax = current.rgb;

  for (int y = -1; y <= 1; ++y) {
    for (int x = -1; x <= 1; ++x) {
      ivec2 sampleCoordinate = clamp(
        pixel + ivec2(x, y),
        ivec2(0),
        size - ivec2(1)
      );
      vec3 neighborhood = texelFetch(tCurrentColor, sampleCoordinate, 0).rgb;
      neighborhoodMin = min(neighborhoodMin, neighborhood);
      neighborhoodMax = max(neighborhoodMax, neighborhood);
    }
  }

  float historyWeight = 0.0;
  vec4 history = current;
  if (uHistoryValid != 0) {
    vec4 motionRecord = texelFetch(tMotionVectors, pixel, 0);
    bool motionValid = motionRecord.z > 0.5;
    vec2 motion = motionRecord.xy;
    ivec2 previousPixel = ivec2(round(vec2(pixel) - motion));
    bool insideHistory =
      all(greaterThanEqual(previousPixel, ivec2(0))) &&
      all(lessThan(previousPixel, size));
    if (motionValid && insideHistory) {
      history = texelFetch(tHistoryColor, previousPixel, 0);
      history.rgb = clamp(history.rgb, neighborhoodMin, neighborhoodMax);
      historyWeight = clamp(uHistoryWeight, 0.0, 0.97);
    }
  }

  vec3 result = mix(current.rgb, history.rgb, historyWeight);
  fragColor = vec4(result, current.a);
}`;

function createHistoryTarget(width, height, index) {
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
  target.texture.name = `GGE WebGL TAA History ${index} RGBA16F`;
  target.texture.colorSpace = NoColorSpace;
  target.texture.generateMipmaps = false;
  target.texture.flipY = false;
  return target;
}

/**
 * WebGL-native temporal resolve with exact pixel-space reprojection.
 *
 * Motion-vector inputs are expressed in pixel units, matching the WebGPU
 * TemporalResolvePass contract. The history is ping-ponged at full viewport
 * size in RGBA16F scene-linear radiance. This pass does not generate motion
 * vectors or change camera jitter; those remain explicit frame-graph inputs.
 */
export class WebGLTemporalResolvePass {
  constructor(renderer, { historyWeight = 0.9 } = {}) {
    if (!renderer?.isWebGLRenderer) {
      throw new TypeError("WebGLTemporalResolvePass requires a WebGLRenderer.");
    }
    if (!Number.isFinite(historyWeight) || historyWeight < 0 || historyWeight > 0.97) {
      throw new RangeError("WebGL TAA historyWeight must be in [0, 0.97].");
    }
    const gl = renderer.getContext();
    if (!gl.getExtension("EXT_color_buffer_float")) {
      throw new Error("GGE WebGL TAA requires EXT_color_buffer_float for RGBA16F history.");
    }
    this.renderer = renderer;
    this.historyWeight = historyWeight;
    this.width = 0;
    this.height = 0;
    this.historyTargets = [];
    this.readIndex = 0;
    this.valid = false;
    this.disposed = false;
    this.initialized = false;

    this.material = new ShaderMaterial({
      name: "GGE WebGL Temporal Anti-Aliasing Resolve",
      glslVersion: GLSL3,
      uniforms: {
        tCurrentColor: { value: null },
        tHistoryColor: { value: null },
        tMotionVectors: { value: null },
        uHistoryValid: { value: 0 },
        uHistoryWeight: { value: historyWeight }
      },
      vertexShader: WEBGL_TAA_VERTEX_SHADER,
      fragmentShader: WEBGL_TAA_FRAGMENT_SHADER,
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
    try {
      this.#validateFloatFramebuffer();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  #validateFloatFramebuffer() {
    const gl = this.renderer.getContext();
    const probe = createHistoryTarget(1, 1, "Capability Probe");
    const previous = this.renderer.getRenderTarget();
    try {
      this.renderer.setRenderTarget(probe);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(
          "WebGL TAA RGBA16F history framebuffer is incomplete (0x" +
          Number(status).toString(16) + ")."
        );
      }
    } finally {
      this.renderer.setRenderTarget(previous);
      probe.dispose();
    }
  }

  async initialize() {
    this.#assertActive();
    if (this.initialized) return this;
    if (typeof this.renderer.compileAsync === "function") {
      await this.renderer.compileAsync(this.scene, this.camera);
    } else {
      this.renderer.compile(this.scene, this.camera);
    }
    this.#assertActive();
    this.initialized = true;
    return this;
  }

  resize(width, height) {
    this.#assertActive();
    if (!Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1) {
      throw new RangeError("WebGL TAA dimensions must be positive safe integers.");
    }
    if (width === this.width && height === this.height) return false;
    const replacements = [
      createHistoryTarget(width, height, 0),
      createHistoryTarget(width, height, 1)
    ];
    const gl = this.renderer.getContext();
    const previous = this.renderer.getRenderTarget();
    try {
      for (const target of replacements) {
        this.renderer.setRenderTarget(target);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
          throw new Error(
            `WebGL TAA history target ${target.texture.name} is incomplete (0x${Number(status).toString(16)}).`
          );
        }
      }
    } catch (error) {
      for (const target of replacements) target.dispose();
      throw error;
    } finally {
      this.renderer.setRenderTarget(previous);
    }

    for (const target of this.historyTargets) target.dispose();
    this.historyTargets = replacements;
    this.width = width;
    this.height = height;
    this.readIndex = 0;
    this.valid = false;
    return true;
  }

  invalidate() {
    this.#assertActive();
    this.valid = false;
    this.readIndex = 0;
  }

  setHistoryWeight(value) {
    this.#assertActive();
    if (!Number.isFinite(value) || value < 0 || value > 0.97) {
      throw new RangeError("WebGL TAA history weight must be in [0, 0.97].");
    }
    this.historyWeight = value;
    this.material.uniforms.uHistoryWeight.value = value;
  }

  async resolve({
    currentColor,
    motionVectors,
    width = currentColor?.image?.width ?? currentColor?.source?.data?.width,
    height = currentColor?.image?.height ?? currentColor?.source?.data?.height,
    historyValid = this.valid,
    historyWeight = this.historyWeight
  } = {}) {
    this.#assertActive();
    await this.initialize();
    for (const [name, texture] of Object.entries({ currentColor, motionVectors })) {
      if (!texture?.isTexture) {
        throw new TypeError(`WebGL TAA ${name} must be a Three.js Texture.`);
      }
    }
    if (!Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1) {
      throw new RangeError("WebGL TAA requires explicit positive integer dimensions.");
    }
    if (currentColor.image?.width && currentColor.image.width !== width ||
        currentColor.image?.height && currentColor.image.height !== height ||
        motionVectors.image?.width && motionVectors.image.width !== width ||
        motionVectors.image?.height && motionVectors.image.height !== height) {
      throw new RangeError("WebGL TAA input texture dimensions do not match the resolve dimensions.");
    }
    if (typeof historyValid !== "boolean") {
      throw new TypeError("WebGL TAA historyValid must be a boolean.");
    }
    if (!Number.isFinite(historyWeight) || historyWeight < 0 || historyWeight > 0.97) {
      throw new RangeError("WebGL TAA historyWeight must be in [0, 0.97].");
    }
    if (this.width !== width || this.height !== height) this.resize(width, height);

    const readTarget = this.historyTargets[this.readIndex];
    const writeIndex = 1 - this.readIndex;
    const writeTarget = this.historyTargets[writeIndex];
    this.material.uniforms.tCurrentColor.value = currentColor;
    this.material.uniforms.tHistoryColor.value = readTarget.texture;
    this.material.uniforms.tMotionVectors.value = motionVectors;
    this.material.uniforms.uHistoryValid.value = historyValid && this.valid ? 1 : 0;
    this.material.uniforms.uHistoryWeight.value = historyWeight;

    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(writeTarget);
      renderer.clear(true, false, false);
      renderer.render(this.scene, this.camera);
    } finally {
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }

    this.readIndex = writeIndex;
    this.valid = true;
    return writeTarget.texture;
  }

  get historyValid() {
    this.#assertActive();
    return this.valid;
  }

  get historyTexture() {
    this.#assertActive();
    if (!this.valid || this.historyTargets.length !== 2) return null;
    return this.historyTargets[this.readIndex].texture;
  }

  #assertActive() {
    if (this.disposed) throw new Error("WebGLTemporalResolvePass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    for (const target of this.historyTargets) target.dispose();
    this.historyTargets.length = 0;
    this.material.dispose();
    this.geometry.dispose();
    this.scene.clear();
    this.renderer = null;
    this.disposed = true;
    this.initialized = false;
    this.valid = false;
  }
}
