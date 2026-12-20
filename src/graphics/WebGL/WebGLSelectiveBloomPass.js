import {
  WebGLRenderTarget,
  RGBAFormat,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  GLSL3,
  ShaderMaterial,
  PlaneGeometry,
  Mesh,
  Scene,
  OrthographicCamera,
  Vector2
} from "three";

export const WEBGL_BLOOM_LAYER = 1;

const BLOOM_MATERIAL_SHADERS = new WeakMap();
const BLOOM_MATERIAL_INSTALLS = new WeakSet();
const BLOOM_OBJECT_INSTALLS = new WeakSet();

/**
 * Applies a per-object bloom contribution while retaining the object's
 * ordinary full-strength main-camera shading. The bloom camera is isolated
 * to WEBGL_BLOOM_LAYER; only that camera receives the contribution scalar.
 *
 * Call after any other material onBeforeCompile hooks (such as CSM setup) so
 * this hook composes with, rather than replaces, their WebGL shader changes.
 */
export function configureWebGLBloomSource(object, intensity = 1, {
  layer = WEBGL_BLOOM_LAYER
} = {}) {
  if (!object?.isObject3D || !object.material) {
    throw new TypeError("WebGL bloom sources require an Object3D with a material.");
  }
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) {
    throw new RangeError("WebGL bloom source intensity must be in [0, 1].");
  }
  if (!Number.isSafeInteger(layer) || layer < 0 || layer > 31) {
    throw new RangeError("WebGL bloom source layer must be an integer in [0, 31].");
  }

  const materials = Array.isArray(object.material) ? object.material : [object.material];
  for (const material of materials) {
    if (!material?.isMaterial) throw new TypeError("WebGL bloom source contains an invalid material.");
    if (BLOOM_MATERIAL_INSTALLS.has(material)) continue;

    const shaderSet = new Set();
    const previousCompile = material.onBeforeCompile;
    const previousCacheKey = material.customProgramCacheKey.bind(material);
    material.onBeforeCompile = function (shader, renderer) {
      previousCompile.call(this, shader, renderer);
      const outputChunk = "#include <opaque_fragment>";
      if (!shader.fragmentShader.includes(outputChunk)) {
        throw new Error("WebGL bloom-mask injection could not locate the material output stage.");
      }
      const mainToken = "void main() {";
      if (!shader.fragmentShader.includes(mainToken)) {
        throw new Error("WebGL bloom-mask injection could not locate the GLSL main function.");
      }
      shader.fragmentShader = shader.fragmentShader.replace(
        mainToken,
        "uniform float ggeBloomMaskIntensity;\n" + mainToken
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        outputChunk,
        outputChunk + "\ngl_FragColor.rgb *= ggeBloomMaskIntensity;"
      );
      shader.uniforms.ggeBloomMaskIntensity = { value: 1 };
      shaderSet.add(shader);
    };
    material.customProgramCacheKey = () =>
      previousCacheKey() + ":gge-webgl-bloom-mask-v1";
    material.needsUpdate = true;
    BLOOM_MATERIAL_SHADERS.set(material, shaderSet);
    BLOOM_MATERIAL_INSTALLS.add(material);
  }

  object.layers.enable(layer);
  object.userData.ggeBloomLayer = layer;
  object.userData.ggeBloomIntensity = intensity;
  if (!BLOOM_OBJECT_INSTALLS.has(object)) {
    const previousRenderHook = object.onBeforeRender;
    object.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
      previousRenderHook.call(this, renderer, scene, camera, geometry, material, group);
      if (scene?.isScene && this.userData.ggeBloomSceneUuid !== scene.uuid) {
        scene.userData.ggeBloomSourceCount = (scene.userData.ggeBloomSourceCount || 0) + 1;
        this.userData.ggeBloomSceneUuid = scene.uuid;
      }
      const shaderSet = BLOOM_MATERIAL_SHADERS.get(material);
      if (!shaderSet) return;
      const bloomCameraMask = 1 << this.userData.ggeBloomLayer;
      const scalar = camera.layers.mask === bloomCameraMask
        ? this.userData.ggeBloomIntensity
        : 1;
      for (const shader of shaderSet) {
        shader.uniforms.ggeBloomMaskIntensity.value = scalar;
      }
    };
    BLOOM_OBJECT_INSTALLS.add(object);
    // Keep scene-level bloom metadata so the HDR pipeline can bypass the
    // complete auxiliary render chain when a scene has no selective sources.
    let root = object;
    while (root.parent) root = root.parent;
    if (root.isScene) {
      root.userData.ggeBloomSourceCount = (root.userData.ggeBloomSourceCount || 0) + 1;
      object.userData.ggeBloomSceneUuid = root.uuid;
    }
  }
  return object;
}

export function evaluateWebGLBloomContribution(luminance, threshold, smoothWidth) {
  if (![luminance, threshold, smoothWidth].every(Number.isFinite) ||
      luminance < 0 || threshold < 0 || smoothWidth <= 0) {
    throw new RangeError("WebGL bloom values require non-negative luminance/threshold and positive smoothWidth.");
  }
  const soft = Math.min(Math.max(luminance - threshold + smoothWidth, 0), smoothWidth * 2);
  const softContribution = soft * soft / (4 * smoothWidth);
  const hardContribution = Math.max(luminance - threshold, 0);
  return Math.min(1, Math.max(hardContribution, softContribution) / Math.max(luminance, 1e-6));
}

function validateOptions(options) {
  const {
    enabled = true,
    strength = 0.42,
    radius = 0.48,
    threshold = 1.05,
    smoothWidth = 0.08,
    resolutionScale = 1,
    layer = WEBGL_BLOOM_LAYER
  } = options;
  if (typeof enabled !== "boolean") throw new TypeError("WebGL bloom enabled must be boolean.");
  if (!Number.isFinite(strength) || strength < 0 || strength > 8) {
    throw new RangeError("WebGL bloom strength must be in [0, 8].");
  }
  if (!Number.isFinite(radius) || radius < 0 || radius > 1) {
    throw new RangeError("WebGL bloom radius must be in [0, 1].");
  }
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 64) {
    throw new RangeError("WebGL bloom threshold must be in [0, 64].");
  }
  if (!Number.isFinite(smoothWidth) || smoothWidth <= 0 || smoothWidth > 8) {
    throw new RangeError("WebGL bloom smoothWidth must be in (0, 8].");
  }
  if (!Number.isFinite(resolutionScale) || resolutionScale < 0.125 || resolutionScale > 1) {
    throw new RangeError("WebGL bloom resolutionScale must be in [0.125, 1].");
  }
  if (!Number.isSafeInteger(layer) || layer < 0 || layer > 31) {
    throw new RangeError("WebGL bloom layer must be an integer in [0, 31].");
  }
  return Object.freeze({ enabled, strength, radius, threshold, smoothWidth, resolutionScale, layer });
}

const FULLSCREEN_VERTEX = `in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const HIGH_PASS_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tInput;
uniform float uThreshold;
uniform float uSmoothWidth;
void main() {
  vec3 color = max(texture(tInput, vUv).rgb, vec3(0.0));
  float sceneLuminance = max(dot(color, vec3(0.2126, 0.7152, 0.0722)), 0.0);
  float knee = max(uSmoothWidth, 1e-4);
  float soft = clamp(sceneLuminance - uThreshold + knee, 0.0, knee * 2.0);
  float softContribution = soft * soft / (knee * 4.0);
  float hardContribution = max(sceneLuminance - uThreshold, 0.0);
  float contribution = clamp(
    max(hardContribution, softContribution) / max(sceneLuminance, 1e-6),
    0.0,
    1.0
  );
  fragColor = vec4(color * contribution, 0.0);
}`;

const BLUR_FRAGMENT = `precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tInput;
uniform vec2 uDirection;
uniform float uSpread;
void main() {
  const float weights[5] = float[5](
    0.2270270270,
    0.1945945946,
    0.1216216216,
    0.0540540541,
    0.0162162162
  );
  vec3 result = texture(tInput, vUv).rgb * weights[0];
  for (int index = 1; index <= 4; index++) {
    vec2 offset = uDirection * float(index) * uSpread;
    result += texture(tInput, vUv + offset).rgb * weights[index];
    result += texture(tInput, vUv - offset).rgb * weights[index];
  }
  fragColor = vec4(result, 0.0);
}`;

function createTarget(width, height, name, depthBuffer = false) {
  const target = new WebGLRenderTarget(width, height, {
    format: RGBAFormat,
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer,
    stencilBuffer: false,
    samples: 0,
    generateMipmaps: false
  });
  target.texture.name = name;
  target.texture.colorSpace = LinearSRGBColorSpace;
  return target;
}

/**
 * Selective WebGL bloom with its own GLSL passes and float render targets.
 * The main scene is rendered separately at its full viewport resolution.
 * Only objects explicitly assigned to the bloom layer enter this auxiliary
 * extraction pass; the resulting linear-HDR radiance is added before ACES 2.
 */
export class WebGLSelectiveBloomPass {
  constructor(renderer, options = {}) {
    if (!renderer?.isWebGLRenderer) {
      throw new TypeError("WebGLSelectiveBloomPass requires a WebGLRenderer.");
    }
    this.renderer = renderer;
    this.options = validateOptions(options);
    this.width = 1;
    this.height = 1;
    this.disposed = false;

    this.sceneTarget = createTarget(1, 1, "GGE WebGL Selective Bloom Scene", true);
    this.highPassTarget = createTarget(1, 1, "GGE WebGL Bloom Soft-Knee Extraction");
    this.blurTarget = createTarget(1, 1, "GGE WebGL Bloom Gaussian Blur");

    this.highPassMaterial = new ShaderMaterial({
      name: "GGE WebGL HDR Bloom Soft-Knee",
      glslVersion: GLSL3,
      uniforms: {
        tInput: { value: null },
        uThreshold: { value: this.options.threshold },
        uSmoothWidth: { value: this.options.smoothWidth }
      },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: HIGH_PASS_FRAGMENT,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      blending: 0
    });
    this.blurMaterial = new ShaderMaterial({
      name: "GGE WebGL Separable HDR Gaussian Blur",
      glslVersion: GLSL3,
      uniforms: {
        tInput: { value: null },
        uDirection: { value: new Vector2(1, 0) },
        uSpread: { value: 1 }
      },
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader: BLUR_FRAGMENT,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      blending: 0
    });

    this.fullscreenGeometry = new PlaneGeometry(2, 2);
    this.fullscreenScene = new Scene();
    this.fullscreenCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.fullscreenMesh = new Mesh(this.fullscreenGeometry, this.highPassMaterial);
    this.fullscreenMesh.frustumCulled = false;
    this.fullscreenScene.add(this.fullscreenMesh);
    try {
      this.#validateTargets();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  #validateTargets() {
    const renderer = this.renderer;
    const gl = renderer.getContext();
    const previousTarget = renderer.getRenderTarget();
    try {
      for (const target of [this.sceneTarget, this.highPassTarget, this.blurTarget]) {
        renderer.setRenderTarget(target);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
          throw new Error(
            `WebGL bloom framebuffer "${target.texture.name}" is incomplete (status 0x${Number(status).toString(16)}).`
          );
        }
      }
    } finally {
      renderer.setRenderTarget(previousTarget);
    }
  }

  #resizeTarget(target, width, height) {
    target.setSize(width, height);
    target.texture.needsUpdate = true;
  }

  resize(width, height) {
    this.#assertActive();
    if (!Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1) {
      throw new RangeError("WebGL bloom source dimensions must be positive safe integers.");
    }
    this.width = width;
    this.height = height;
    const targetWidth = Math.max(1, Math.round(width * this.options.resolutionScale));
    const targetHeight = Math.max(1, Math.round(height * this.options.resolutionScale));
    let changed = false;
    for (const target of [this.sceneTarget, this.highPassTarget, this.blurTarget]) {
      if (target.width !== targetWidth || target.height !== targetHeight) {
        this.#resizeTarget(target, targetWidth, targetHeight);
        changed = true;
      }
    }
    if (changed) this.#validateTargets();
  }

  #drawFullscreen(renderer, material, target) {
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    this.fullscreenMesh.material = material;
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(target);
      renderer.clear(true, false, false);
      renderer.render(this.fullscreenScene, this.fullscreenCamera);
    } finally {
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }
  }

  render(scene, camera) {
    this.#assertActive();
    if (!this.options.enabled) return null;
    if (!scene?.isScene || !camera?.isCamera) {
      throw new TypeError("WebGL bloom requires a Scene and Camera.");
    }
    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    const previousShadowAutoUpdate = renderer.shadowMap.autoUpdate;
    const previousLayerMask = camera.layers.mask;
    try {
      camera.layers.set(this.options.layer);
      renderer.autoClear = false;
      // The full-resolution scene pass has already produced this frame's
      // cascaded shadow maps. Reuse them instead of rendering shadows again.
      renderer.shadowMap.autoUpdate = false;
      renderer.setRenderTarget(this.sceneTarget);
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
    } finally {
      camera.layers.mask = previousLayerMask;
      renderer.shadowMap.autoUpdate = previousShadowAutoUpdate;
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }

    this.highPassMaterial.uniforms.tInput.value = this.sceneTarget.texture;
    this.#drawFullscreen(renderer, this.highPassMaterial, this.highPassTarget);

    const spread = 1 + this.options.radius * 5;
    this.blurMaterial.uniforms.uSpread.value = spread;
    this.blurMaterial.uniforms.tInput.value = this.highPassTarget.texture;
    this.blurMaterial.uniforms.uDirection.value.set(1 / this.highPassTarget.width, 0);
    this.#drawFullscreen(renderer, this.blurMaterial, this.blurTarget);

    this.blurMaterial.uniforms.tInput.value = this.blurTarget.texture;
    this.blurMaterial.uniforms.uDirection.value.set(0, 1 / this.highPassTarget.height);
    this.#drawFullscreen(renderer, this.blurMaterial, this.highPassTarget);
    return this.highPassTarget.texture;
  }

  get strength() {
    return this.options.enabled ? this.options.strength : 0;
  }

  #assertActive() {
    if (this.disposed) throw new Error("WebGLSelectiveBloomPass has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    for (const target of [this.sceneTarget, this.highPassTarget, this.blurTarget]) target.dispose();
    this.highPassMaterial.dispose();
    this.blurMaterial.dispose();
    this.fullscreenGeometry.dispose();
    this.fullscreenScene.remove(this.fullscreenMesh);
    this.renderer = null;
    this.disposed = true;
  }
}
