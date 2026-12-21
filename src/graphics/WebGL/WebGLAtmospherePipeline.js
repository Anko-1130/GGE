import {
  ClampToEdgeWrapping,
  EquirectangularReflectionMapping,
  GLSL3,
  HalfFloatType,
  LinearFilter,
  NoColorSpace,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  Mesh,
  Vector3,
  WebGLRenderTarget
} from "three";
import { createAtmosphereModel } from "../Environment/AtmosphereModel.js";
import {
  calculateSolarDirection,
  calculateMoonDirection,
  normalizeSunDirection,
  createSkyViewParameters
} from "../Environment/SkyViewConfig.js";
import { solarSpectrumToLinearSRGB } from "../Color/SpectralColorimetry.js";
import { WebGLSH9Projector } from "./WebGLSH9Projector.js";
import {
  ATMOSPHERE_FULLSCREEN_VERTEX,
  ATMOSPHERE_TRANSMITTANCE_FRAGMENT,
  ATMOSPHERE_MULTI_SCATTERING_FRAGMENT,
  ATMOSPHERE_SKY_VIEW_FRAGMENT
} from "./AtmosphereGLSLShaders.js";

export const WEBGL_ATMOSPHERE_QUALITY = Object.freeze({
  transmittance: Object.freeze({ width: 512, height: 128, integrationSteps: 96 }),
  multipleScattering: Object.freeze({
    width: 128, height: 64, directionSamples: 48, pathSteps: 12
  }),
  skyView: Object.freeze({ width: 1536, height: 768, integrationSteps: 96 })
});

function validateDimension(value, name, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new RangeError(name + " must be a positive safe integer within the WebGL texture limit.");
  }
}

export function validateWebGLAtmosphereQuality(quality = WEBGL_ATMOSPHERE_QUALITY, maximumTextureSize = 16384) {
  if (!quality || typeof quality !== "object") {
    throw new TypeError("WebGL atmosphere quality must be an object.");
  }
  for (const [name, defaults] of Object.entries(WEBGL_ATMOSPHERE_QUALITY)) {
    const value = quality[name] ?? defaults;
    if (!value || typeof value !== "object") {
      throw new TypeError("WebGL atmosphere " + name + " dimensions must be an object.");
    }
    validateDimension(value.width ?? defaults.width, name + " width", maximumTextureSize);
    validateDimension(value.height ?? defaults.height, name + " height", maximumTextureSize);
  }
  const transmittance = quality.transmittance ?? WEBGL_ATMOSPHERE_QUALITY.transmittance;
  const multi = quality.multipleScattering ?? WEBGL_ATMOSPHERE_QUALITY.multipleScattering;
  const sky = quality.skyView ?? WEBGL_ATMOSPHERE_QUALITY.skyView;
  if ((transmittance.width ?? 512) < 16 || (transmittance.height ?? 128) < 4 ||
      (multi.width ?? 128) < 16 || (multi.height ?? 64) < 8 ||
      (sky.width ?? 1536) < 16 || (sky.height ?? 768) < 8) {
    throw new RangeError("WebGL atmosphere LUT dimensions are below their supported minimum.");
  }
  return Object.freeze({
    transmittance: Object.freeze({ ...WEBGL_ATMOSPHERE_QUALITY.transmittance, ...transmittance }),
    multipleScattering: Object.freeze({ ...WEBGL_ATMOSPHERE_QUALITY.multipleScattering, ...multi }),
    skyView: Object.freeze({ ...WEBGL_ATMOSPHERE_QUALITY.skyView, ...sky })
  });
}

function createAtmosphereTarget(width, height, name, {
  wrapS = ClampToEdgeWrapping,
  wrapT = ClampToEdgeWrapping,
  mapping = null
} = {}) {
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
  target.texture.name = name;
  target.texture.colorSpace = NoColorSpace;
  target.texture.wrapS = wrapS;
  target.texture.wrapT = wrapT;
  target.texture.generateMipmaps = false;
  target.texture.flipY = false;
  target.texture.premultiplyAlpha = false;
  target.texture.mapping = mapping ?? target.texture.mapping;
  return target;
}

function createMaterial(name, fragmentShader, uniforms) {
  return new ShaderMaterial({
    name,
    glslVersion: GLSL3,
    uniforms,
    vertexShader: ATMOSPHERE_FULLSCREEN_VERTEX,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
    transparent: false,
    toneMapped: false,
    blending: 0
  });
}

function validateModel(model) {
  if (!model || typeof model !== "object") {
    throw new TypeError("A validated atmosphere model is required.");
  }
  return model;
}

/**
 * Independent WebGL 2 atmosphere implementation.
 *
 * The three stages are GLSL fragment passes rendering into native RGBA16F
 * targets. No WebGPU compute shader, GPUDevice resource, WGSL module, or
 * CPU readback is used. The output keeps the same reference LUT dimensions
 * and integration/sample counts as GGE's current WebGPU atmosphere path.
 */
export class WebGLAtmospherePipeline {
  constructor(renderer, atmosphereModel = {}, skyOptions = {}, quality = WEBGL_ATMOSPHERE_QUALITY) {
    if (!renderer?.isWebGLRenderer) {
      throw new TypeError("WebGLAtmospherePipeline requires an initialized WebGLRenderer.");
    }
    const gl = renderer.getContext();
    if (!gl.getExtension("EXT_color_buffer_float")) {
      throw new Error("GGE WebGL atmosphere requires EXT_color_buffer_float for RGBA16F LUT rendering.");
    }
    const maximumTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
    this.quality = validateWebGLAtmosphereQuality(quality, maximumTextureSize);
    this.model = validateModel(createAtmosphereModel(atmosphereModel));
    const initialSkyOptions = {
      integrationSteps: this.quality.skyView.integrationSteps,
      ...skyOptions
    };
    const initialSunDirection = normalizeSunDirection(
      initialSkyOptions.sunDirection ?? [0, 0.92, 0.392]
    );
    this.options = createSkyViewParameters({
      ...initialSkyOptions,
      solarSpectrum: initialSkyOptions.solarSpectrum ??
        solarSpectrumToLinearSRGB({
          solarElevationRadians: Math.asin(initialSunDirection[1])
        })
    });
    this.renderer = renderer;
    this.disposed = false;
    this.initialized = false;
    this.initializePromise = null;
    this.operationQueue = Promise.resolve();
    this.disposePromise = null;
    this.lastGeneration = null;
    this.diffuseSH9 = null;
    this.transmittanceTarget = null;
    this.multiScatteringTarget = null;
    this.skyViewTarget = null;

    const model = this.model;
    this.transmittanceMaterial = createMaterial(
      "GGE WebGL Atmospheric Transmittance / GLSL",
      ATMOSPHERE_TRANSMITTANCE_FRAGMENT,
      {
        uGroundRadius: { value: model.groundRadius },
        uTopRadius: { value: model.atmosphereRadius },
        uRayleighScaleHeight: { value: model.rayleighScaleHeight },
        uMieScaleHeight: { value: model.mieScaleHeight },
        uRayleighScattering: { value: new Vector3(...model.rayleighScattering) },
        uMieScattering: { value: model.mieScattering },
        uOzoneAbsorption: { value: new Vector3(...model.ozoneAbsorption) },
        uOzonePeakAltitude: { value: model.ozonePeakAltitude },
        uOzoneHalfWidth: { value: model.ozoneHalfWidth },
        uMieAbsorption: { value: model.mieAbsorption },
        uIntegrationSteps: { value: this.quality.transmittance.integrationSteps }
      }
    );
    this.multiScatteringMaterial = createMaterial(
      "GGE WebGL Atmospheric Multiple Scattering / GLSL",
      ATMOSPHERE_MULTI_SCATTERING_FRAGMENT,
      {
        tTransmittance: { value: null },
        uGroundRadius: { value: model.groundRadius },
        uTopRadius: { value: model.atmosphereRadius },
        uRayleighScaleHeight: { value: model.rayleighScaleHeight },
        uMieScaleHeight: { value: model.mieScaleHeight },
        uRayleighScattering: { value: new Vector3(...model.rayleighScattering) },
        uMieScattering: { value: model.mieScattering },
        uSolarIrradiance: { value: this.quality.multipleScattering.solarIrradiance ?? this.options.solarIrradiance },
        uMieG: { value: this.options.mieG },
        uOzoneAbsorption: { value: new Vector3(...model.ozoneAbsorption) },
        uOzonePeakAltitude: { value: model.ozonePeakAltitude },
        uOzoneHalfWidth: { value: model.ozoneHalfWidth },
        uMieAbsorption: { value: model.mieAbsorption },
        uDirectionSamples: { value: this.quality.multipleScattering.directionSamples },
        uPathSteps: { value: this.quality.multipleScattering.pathSteps }
      }
    );
    this.skyViewMaterial = createMaterial(
      "GGE WebGL Atmospheric Sky View / GLSL",
      ATMOSPHERE_SKY_VIEW_FRAGMENT,
      {
        tTransmittance: { value: null },
        tMultiScattering: { value: null },
        uSunDirection: { value: new Vector3(...this.options.sunDirection) },
        uSolarSpectrum: { value: new Vector3(...this.options.solarSpectrum) },
        uGroundRadius: { value: model.groundRadius },
        uTopRadius: { value: model.atmosphereRadius },
        uCameraAltitude: { value: this.options.cameraAltitude },
        uRayleighScaleHeight: { value: model.rayleighScaleHeight },
        uRayleighScattering: { value: new Vector3(...model.rayleighScattering) },
        uMieScattering: { value: model.mieScattering },
        uMieScaleHeight: { value: model.mieScaleHeight },
        uSolarIrradiance: { value: this.options.solarIrradiance },
        uMieG: { value: this.options.mieG },
        uGroundAlbedo: { value: this.options.groundAlbedo },
        uOzoneAbsorption: { value: new Vector3(...model.ozoneAbsorption) },
        uOzonePeakAltitude: { value: model.ozonePeakAltitude },
        uOzoneHalfWidth: { value: model.ozoneHalfWidth },
        uMieAbsorption: { value: model.mieAbsorption },
        uMoonPhase: { value: this.options.moonPhase },
        uAirglowIntensity: { value: this.options.airglowIntensity },
        uAuroraIntensity: { value: this.options.auroraIntensity },
        uLightPollution: { value: this.options.lightPollution },
        uStarIntensity: { value: this.options.starIntensity },
        uGalacticIntensity: { value: this.options.galacticIntensity },
        uZodiacalIntensity: { value: this.options.zodiacalIntensity },
        uTimeSeconds: { value: this.options.timeSeconds },
        uIntegrationSteps: { value: this.options.integrationSteps }
      }
    );

    this.fullscreenGeometry = new PlaneGeometry(2, 2);
    this.fullscreenScene = new Scene();
    this.fullscreenCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.fullscreenMesh = new Mesh(this.fullscreenGeometry, this.transmittanceMaterial);
    this.fullscreenMesh.frustumCulled = false;
    this.fullscreenScene.add(this.fullscreenMesh);
    try {
      this.transmittanceTarget = createAtmosphereTarget(
        this.quality.transmittance.width,
        this.quality.transmittance.height,
        "GGE WebGL Atmospheric Transmittance RGBA16F"
      );
      this.multiScatteringTarget = createAtmosphereTarget(
        this.quality.multipleScattering.width,
        this.quality.multipleScattering.height,
        "GGE WebGL Atmospheric Multiple Scattering RGBA16F"
      );
      this.skyViewTarget = createAtmosphereTarget(
        this.quality.skyView.width,
        this.quality.skyView.height,
        "GGE WebGL Atmospheric Sky View RGBA16F",
        {
          wrapS: RepeatWrapping,
          wrapT: ClampToEdgeWrapping,
          mapping: EquirectangularReflectionMapping
        }
      );
      this.#validateFramebuffers();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  #validateFramebuffers() {
    const gl = this.renderer.getContext();
    const previousTarget = this.renderer.getRenderTarget();
    try {
      for (const target of [
        this.transmittanceTarget,
        this.multiScatteringTarget,
        this.skyViewTarget
      ]) {
        this.renderer.setRenderTarget(target);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
          throw new Error(
            `WebGL atmosphere framebuffer "${target.texture.name}" is incomplete (0x${Number(status).toString(16)}).`
          );
        }
      }
    } finally {
      this.renderer.setRenderTarget(previousTarget);
    }
  }

  initialize() {
    this.#assertActive();
    if (this.initialized) return Promise.resolve(this);
    if (this.initializePromise) return this.initializePromise;
    const operation = this.#initializeInternal();
    this.initializePromise = operation;
    operation.finally(() => {
      if (this.initializePromise === operation) this.initializePromise = null;
    }).catch(() => {});
    return operation;
  }

  async #initializeInternal() {
    this.#assertActive();
    if (this.initialized) return this;
    const scenes = [
      this.transmittanceMaterial,
      this.multiScatteringMaterial,
      this.skyViewMaterial
    ].map(material => {
      const scene = new Scene();
      scene.add(new Mesh(this.fullscreenGeometry, material));
      return scene;
    });
    try {
      if (typeof this.renderer.compileAsync === "function") {
        await Promise.all(scenes.map(scene => this.renderer.compileAsync(scene, this.fullscreenCamera)));
      } else {
        for (const scene of scenes) this.renderer.compile(scene, this.fullscreenCamera);
      }
    } finally {
      for (const scene of scenes) scene.clear();
    }
    this.#assertActive();
    this.initialized = true;
    return this;
  }

  #render(material, target) {
    const renderer = this.renderer;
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

  #updateMultipleUniforms() {
    const uniforms = this.multiScatteringMaterial.uniforms;
    uniforms.uSolarIrradiance.value = this.options.solarIrradiance;
    uniforms.uMieG.value = this.options.mieG;
  }

  #updateSkyUniforms() {
    const uniforms = this.skyViewMaterial.uniforms;
    uniforms.uSunDirection.value.fromArray(this.options.sunDirection);
    uniforms.uSolarSpectrum.value.fromArray(this.options.solarSpectrum);
    uniforms.uCameraAltitude.value = this.options.cameraAltitude;
    uniforms.uSolarIrradiance.value = this.options.solarIrradiance;
    uniforms.uMieG.value = this.options.mieG;
    uniforms.uGroundAlbedo.value = this.options.groundAlbedo;
    uniforms.uMoonPhase.value = this.options.moonPhase;
    uniforms.uAirglowIntensity.value = this.options.airglowIntensity;
    uniforms.uAuroraIntensity.value = this.options.auroraIntensity;
    uniforms.uLightPollution.value = this.options.lightPollution;
    uniforms.uStarIntensity.value = this.options.starIntensity;
    uniforms.uGalacticIntensity.value = this.options.galacticIntensity;
    uniforms.uZodiacalIntensity.value = this.options.zodiacalIntensity;
    uniforms.uTimeSeconds.value = this.options.timeSeconds;
    uniforms.uIntegrationSteps.value = this.options.integrationSteps;
  }

  #renderTransmittance() {
    this.#render(this.transmittanceMaterial, this.transmittanceTarget);
  }

  #renderMultipleScattering() {
    this.multiScatteringMaterial.uniforms.tTransmittance.value = this.transmittanceTarget.texture;
    this.#updateMultipleUniforms();
    this.#render(this.multiScatteringMaterial, this.multiScatteringTarget);
  }

  #renderSkyView() {
    this.diffuseSH9 = null;
    this.skyViewMaterial.uniforms.tTransmittance.value = this.transmittanceTarget.texture;
    this.skyViewMaterial.uniforms.tMultiScattering.value = this.multiScatteringTarget.texture;
    this.#updateSkyUniforms();
    this.#render(this.skyViewMaterial, this.skyViewTarget);
  }

  #enqueueOperation(operation) {
    this.#assertActive();
    const next = this.operationQueue.catch(() => {}).then(() => {
      this.#assertActive();
      return operation();
    });
    this.operationQueue = next;
    // Keep a rejection attached to the stored chain; the original promise is
    // still returned to the caller so the operation failure remains visible.
    next.catch(() => {});
    return next;
  }

  generate() {
    return this.#enqueueOperation(() => this.#generateInternal());
  }

  async #generateInternal() {
    this.#assertActive();
    await this.initialize();
    this.#assertActive();
    this.#renderTransmittance();
    this.#renderMultipleScattering();
    this.#renderSkyView();
    this.lastGeneration = Object.freeze({
      transmittance: true,
      multipleScattering: true,
      skyView: true
    });
    return this.skyTexture;
  }

  update(options = {}) {
    return this.#enqueueOperation(() => this.#updateInternal(options));
  }

  async #updateInternal(options = {}) {
    this.#assertActive();
    if (!options || typeof options !== "object" || Array.isArray(options)) {
      throw new TypeError("WebGL atmosphere updates require an options object.");
    }
    await this.initialize();
    this.#assertActive();
    // A parameter update may be the first public call. Initialize dependent
    // LUTs inside this serialized operation instead of enqueueing recursively.
    if (!this.lastGeneration) await this.#generateInternal();
    const previous = this.options;
    const updateOptions = { ...options };
    if (updateOptions.sunDirection !== undefined && updateOptions.solarSpectrum === undefined) {
      const direction = normalizeSunDirection(updateOptions.sunDirection);
      updateOptions.solarSpectrum = solarSpectrumToLinearSRGB({
        solarElevationRadians: Math.asin(direction[1])
      });
    }
    const nextOptions = createSkyViewParameters({ ...previous, ...updateOptions });
    const multipleScatteringChanged =
      nextOptions.solarIrradiance !== previous.solarIrradiance ||
      nextOptions.mieG !== previous.mieG;
    try {
      this.options = nextOptions;
      if (multipleScatteringChanged) this.#renderMultipleScattering();
      this.#renderSkyView();
      this.lastGeneration = Object.freeze({
        transmittance: false,
        multipleScattering: multipleScatteringChanged,
        skyView: true
      });
      return this.skyTexture;
    } catch (error) {
      this.options = previous;
      try {
        if (multipleScatteringChanged) this.#renderMultipleScattering();
        this.#renderSkyView();
      } catch (restoreError) {
        throw new AggregateError(
          [error, restoreError],
          "WebGL atmosphere update failed and the previous sky state could not be fully restored."
        );
      }
      throw error;
    }
  }

  async setTimeOfDay(hours, {
    latitude = 35.68,
    dayOfYear = 172,
    moonPhase,
    ...skyOptions
  } = {}) {
    const sunDirection = calculateSolarDirection(hours, latitude, dayOfYear);
    const timeSeconds = skyOptions.timeSeconds ?? (hours * 3600 + dayOfYear * 86400);
    const solarSpectrum = skyOptions.solarSpectrum ?? solarSpectrumToLinearSRGB({
      solarElevationRadians: Math.asin(sunDirection[1])
    });
    return this.update({
      ...skyOptions,
      sunDirection,
      timeSeconds,
      solarSpectrum,
      ...(moonPhase === undefined ? {} : { moonPhase })
    });
  }

  projectDiffuseSH9() {
    return this.#enqueueOperation(() => this.#projectDiffuseSH9Internal());
  }

  async #projectDiffuseSH9Internal() {
    this.#assertActive();
    if (!this.lastGeneration) await this.#generateInternal();
    this.#assertActive();
    if (this.diffuseSH9) return this.diffuseSH9;
    const projector = new WebGLSH9Projector(
      this.renderer,
      this.skyViewTarget.width,
      this.skyViewTarget.height
    );
    try {
      this.diffuseSH9 = await projector.project(this.skyViewTarget);
      return this.diffuseSH9;
    } finally {
      // SH projection is on demand. Release its large temporary reduction
      // chain immediately; the final 9 RGB coefficients remain CPU-resident.
      projector.dispose();
    }
  }

  get skyTexture() {
    this.#assertActive();
    if (!this.skyViewTarget) throw new Error("Generate the WebGL atmosphere before accessing its sky texture.");
    return this.skyViewTarget.texture;
  }

  get transmittanceTexture() {
    this.#assertActive();
    return this.transmittanceTarget?.texture ?? null;
  }

  get multipleScatteringTexture() {
    this.#assertActive();
    return this.multiScatteringTarget?.texture ?? null;
  }

  get lightingState() {
    const sunDirection = [...this.options.sunDirection];
    return Object.freeze({
      sunDirection: Object.freeze(sunDirection),
      moonDirection: Object.freeze(calculateMoonDirection(sunDirection, this.options.moonPhase)),
      solarIrradiance: this.options.solarIrradiance,
      moonPhase: this.options.moonPhase,
      solarSpectrum: this.options.solarSpectrum
    });
  }

  #assertActive() {
    if (this.disposed) throw new Error("WebGLAtmospherePipeline has been disposed.");
  }

  dispose() {
    if (this.disposePromise) return this.disposePromise;
    if (this.disposed) return Promise.resolve();
    this.disposed = true;
    const pending = [this.operationQueue, this.initializePromise].filter(Boolean);
    this.disposePromise = Promise.allSettled(pending).then(() => {
      this.transmittanceTarget?.dispose();
      this.multiScatteringTarget?.dispose();
      this.skyViewTarget?.dispose();
      this.transmittanceMaterial?.dispose();
      this.multiScatteringMaterial?.dispose();
      this.skyViewMaterial?.dispose();
      this.fullscreenGeometry?.dispose();
      this.fullscreenScene?.clear();
      this.transmittanceTarget = null;
      this.multiScatteringTarget = null;
      this.skyViewTarget = null;
      this.renderer = null;
      this.initialized = false;
    });
    this.disposePromise.catch(error => console.error("GGE WebGL atmosphere disposal failed:", error));
    return this.disposePromise;
  }
}
