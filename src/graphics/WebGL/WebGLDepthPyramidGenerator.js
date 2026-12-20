import {
  FloatType,
  GLSL3,
  NearestFilter,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  RedFormat,
  Scene,
  ShaderMaterial,
  Mesh,
  Vector4,
  WebGLRenderTarget
} from "three";
export function getWebGLDepthPyramidMipCount(width, height) {
  if (!Number.isSafeInteger(width) || width < 1 ||
      !Number.isSafeInteger(height) || height < 1) {
    throw new RangeError("WebGL depth pyramid dimensions must be positive safe integers.");
  }
  return Math.floor(Math.log2(Math.max(width, height))) + 1;
}


export const WEBGL_DEPTH_COPY_FRAGMENT = `precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tSourceDepth;
uniform ivec2 uSize;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  if (any(greaterThanEqual(pixel, uSize))) discard;
  float depth = texelFetch(tSourceDepth, pixel, 0).r;
  fragColor = vec4(depth, 0.0, 0.0, 1.0);
}`;

export const WEBGL_DEPTH_REDUCE_FRAGMENT = `precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tSourcePyramid;
uniform int uSourceMip;
uniform ivec2 uSourceSize;
uniform ivec2 uDestinationSize;
void main() {
  ivec2 destination = ivec2(gl_FragCoord.xy);
  ivec2 origin = destination * 2;
  float farthestDepth = 0.0;

  for (int y = 0; y < 3; ++y) {
    for (int x = 0; x < 3; ++x) {
      bool includeExtraX = x == 2 &&
        destination.x == uDestinationSize.x - 1 &&
        (uSourceSize.x % 2) == 1;
      bool includeExtraY = y == 2 &&
        destination.y == uDestinationSize.y - 1 &&
        (uSourceSize.y % 2) == 1;
      bool includeX = x < 2 || includeExtraX;
      bool includeY = y < 2 || includeExtraY;
      ivec2 coordinate = origin + ivec2(x, y);
      if (includeX && includeY &&
          all(lessThan(coordinate, uSourceSize))) {
        float depth = texelFetch(tSourcePyramid, coordinate, uSourceMip).r;
        farthestDepth = max(farthestDepth, depth);
      }
    }
  }
  fragColor = vec4(farthestDepth, 0.0, 0.0, 1.0);
}`;

export const WEBGL_DEPTH_COPY_MIP_FRAGMENT = `precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tSource;
uniform ivec2 uSize;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  if (any(greaterThanEqual(pixel, uSize))) discard;
  fragColor = texelFetch(tSource, pixel, 0);
}`;

export function createWebGLDepthPyramidLevels(width, height) {
  const mipLevelCount = getWebGLDepthPyramidMipCount(width, height);
  const levels = [];
  for (let level = 0; level < mipLevelCount; level += 1) {
    levels.push(Object.freeze({
      level,
      width: Math.max(1, width >> level),
      height: Math.max(1, height >> level)
    }));
  }
  return Object.freeze(levels);
}

function createMaterial(name, fragmentShader, uniforms) {
  return new ShaderMaterial({
    name,
    glslVersion: GLSL3,
    uniforms,
    vertexShader: `in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    blending: 0
  });
}

function createFloatTarget(width, height, name, { mipLevelCount = 1 } = {}) {
  const target = new WebGLRenderTarget(width, height, {
    format: RedFormat,
    type: FloatType,
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
    samples: 0,
    generateMipmaps: false
  });
  target.texture.name = name;
  target.texture.colorSpace = NoColorSpace;
  target.texture.generateMipmaps = false;
  target.texture.flipY = false;
  if (mipLevelCount > 1) {
    // Three.js WebGLRenderer allocates a framebuffer for every supplied
    // texture mip descriptor and exposes setRenderTarget(target, 0, mip).
    // Each mip is explicitly rendered with max reduction; driver-generated
    // averaging mipmaps are never used for the depth hierarchy.
    target.texture.mipmaps = createWebGLDepthPyramidLevels(width, height)
      .map(level => ({
        data: null,
        width: level.width,
        height: level.height
      }));
  }
  return target;
}

/**
 * WebGL 2 hierarchical Z generator.
 *
 * Every mip is generated with an explicit max-depth GLSL reduction. The
 * destination mip chain is never sampled while attached: each reduction is
 * rendered into a reusable scratch target, then copied into the next mip.
 */
export class WebGLDepthPyramidGenerator {
  constructor(renderer) {
    if (!renderer?.isWebGLRenderer) {
      throw new TypeError("WebGLDepthPyramidGenerator requires a WebGLRenderer.");
    }
    if (!renderer.getContext().getExtension("EXT_color_buffer_float")) {
      throw new Error("WebGL depth pyramid requires EXT_color_buffer_float for R32F targets.");
    }
    this.renderer = renderer;
    this.levels = [];
    this.textureTarget = null;
    this.scratchTarget = null;
    this.width = 0;
    this.height = 0;
    this.disposed = false;

    this.copyMaterial = createMaterial(
      "GGE WebGL Hi-Z Depth Copy / GLSL",
      WEBGL_DEPTH_COPY_FRAGMENT,
      {
        tSourceDepth: { value: null },
        uSize: { value: [1, 1] }
      }
    );
    this.reduceMaterial = createMaterial(
      "GGE WebGL Hi-Z Max Reduction / GLSL",
      WEBGL_DEPTH_REDUCE_FRAGMENT,
      {
        tSourcePyramid: { value: null },
        uSourceMip: { value: 0 },
        uSourceSize: { value: [1, 1] },
        uDestinationSize: { value: [1, 1] }
      }
    );
    this.copyMipMaterial = createMaterial(
      "GGE WebGL Hi-Z Mip Publication / GLSL",
      WEBGL_DEPTH_COPY_MIP_FRAGMENT,
      {
        tSource: { value: null },
        uSize: { value: [1, 1] }
      }
    );
    this.geometry = new PlaneGeometry(2, 2);
    this.scene = new Scene();
    this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.mesh = new Mesh(this.geometry, this.copyMaterial);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  #assertActive() {
    if (this.disposed) throw new Error("WebGLDepthPyramidGenerator has been disposed.");
  }

  #render(material, target, mipLevel = 0, {
    viewportWidth = null,
    viewportHeight = null,
    clear = true
  } = {}) {
    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    const previousViewport = renderer.getViewport(new Vector4());
    const previousAutoClear = renderer.autoClear;
    this.mesh.material = material;
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(target, 0, mipLevel);
      if (viewportWidth !== null && viewportHeight !== null) {
        renderer.setViewport(0, 0, viewportWidth, viewportHeight);
      }
      if (clear) renderer.clear(true, false, false);
      renderer.render(this.scene, this.camera);
    } finally {
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
      renderer.setViewport(previousViewport);
    }
  }

  #allocate(width, height) {
    const levels = createWebGLDepthPyramidLevels(width, height);
    const textureTarget = createFloatTarget(
      width,
      height,
      "GGE WebGL Hi-Z Depth Pyramid R32F",
      { mipLevelCount: levels.length }
    );
    const scratchTarget = createFloatTarget(
      levels[1]?.width ?? 1,
      levels[1]?.height ?? 1,
      "GGE WebGL Hi-Z Reduction Scratch R32F"
    );
    const renderer = this.renderer;
    const gl = renderer.getContext();
    const previous = renderer.getRenderTarget();
    try {
      for (const level of levels) {
        renderer.setRenderTarget(textureTarget, 0, level.level);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
          throw new Error(
            `WebGL Hi-Z mip ${level.level} framebuffer is incomplete (0x${Number(status).toString(16)}).`
          );
        }
      }
      renderer.setRenderTarget(scratchTarget);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(
          "WebGL Hi-Z scratch framebuffer is incomplete (0x" +
          Number(status).toString(16) + ")."
        );
      }
    } catch (error) {
      textureTarget.dispose();
      scratchTarget.dispose();
      throw error;
    } finally {
      renderer.setRenderTarget(previous);
    }

    const oldTexture = this.textureTarget;
    const oldScratch = this.scratchTarget;
    textureTarget.texture.mipLevelCount = levels.length;
    this.textureTarget = textureTarget;
    this.scratchTarget = scratchTarget;
    this.width = width;
    this.height = height;
    this.levels = levels;
    oldTexture?.dispose();
    oldScratch?.dispose();
  }

  async generate(depthTexture, width, height) {
    this.#assertActive();
    if (!depthTexture?.isDepthTexture) {
      throw new TypeError("WebGL Hi-Z input must be a Three.js DepthTexture.");
    }
    if (!Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1) {
      throw new RangeError("WebGL Hi-Z dimensions must be positive safe integers.");
    }
    const depthImage = depthTexture.image ?? depthTexture.source?.data;
    if (depthImage?.width && depthImage.width !== width ||
        depthImage?.height && depthImage.height !== height) {
      throw new RangeError("WebGL Hi-Z depth texture dimensions do not match the requested pyramid size.");
    }
    const gl = this.renderer.getContext();
    const maximum = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
    if (width > maximum || height > maximum) {
      throw new RangeError("WebGL Hi-Z dimensions exceed MAX_TEXTURE_SIZE.");
    }
    if (width !== this.width || height !== this.height) this.#allocate(width, height);

    const first = this.levels[0];
    this.copyMaterial.uniforms.tSourceDepth.value = depthTexture;
    this.copyMaterial.uniforms.uSize.value = [first.width, first.height];
    this.#render(this.copyMaterial, this.textureTarget, 0);

    for (let level = 1; level < this.levels.length; level += 1) {
      const source = this.levels[level - 1];
      const destination = this.levels[level];
      this.reduceMaterial.uniforms.tSourcePyramid.value = this.textureTarget.texture;
      this.reduceMaterial.uniforms.uSourceMip.value = source.level;
      this.reduceMaterial.uniforms.uSourceSize.value = [source.width, source.height];
      this.reduceMaterial.uniforms.uDestinationSize.value = [
        destination.width,
        destination.height
      ];
      this.#render(this.reduceMaterial, this.scratchTarget, 0, {
        viewportWidth: destination.width,
        viewportHeight: destination.height,
        clear: false
      });

      this.copyMipMaterial.uniforms.tSource.value = this.scratchTarget.texture;
      this.copyMipMaterial.uniforms.uSize.value = [
        destination.width,
        destination.height
      ];
      this.#render(this.copyMipMaterial, this.textureTarget, level);
    }
    return this.textureTarget.texture;
  }

  get texture() {
    this.#assertActive();
    return this.textureTarget?.texture ?? null;
  }

  get mipLevelCount() {
    this.#assertActive();
    return this.levels.length;
  }

  dispose() {
    if (this.disposed) return;
    this.textureTarget?.dispose();
    this.scratchTarget?.dispose();
    this.copyMaterial.dispose();
    this.reduceMaterial.dispose();
    this.copyMipMaterial.dispose();
    this.geometry.dispose();
    this.scene.clear();
    this.textureTarget = null;
    this.scratchTarget = null;
    this.renderer = null;
    this.levels = [];
    this.disposed = true;
  }
}
