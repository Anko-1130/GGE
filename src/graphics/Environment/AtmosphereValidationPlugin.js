import { AtmosphereTransmittanceLUT } from "./AtmosphereTransmittanceLUT.js";
import { AtmosphereSkyViewLUT } from "./AtmosphereSkyViewLUT.js";
import { AtmosphereMultiScatteringLUT } from "./AtmosphereMultiScatteringLUT.js";
import { calculateSolarDirection, calculateMoonDirection, normalizeSunDirection, createSkyViewParameters } from "./SkyViewConfig.js";
import { solarSpectrumToLinearSRGB } from "../Color/SpectralColorimetry.js";
import { projectEquirectangularToSH9 } from "../GI/EquirectangularSH9.js";
import {
  Color,
  ClampToEdgeWrapping,
  DataTexture,
  EquirectangularReflectionMapping,
  HalfFloatType,
  LinearFilter,
  LinearSRGBColorSpace,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat
} from "three/webgpu";

function halfToFloat(value) {
  const sign = (value & 0x8000) ? -1 : 1;
  const exponent = (value >> 10) & 0x1f;
  const mantissa = value & 0x03ff;
  if (exponent === 0) return sign * mantissa * 2 ** -24;
  if (exponent === 0x1f) return mantissa === 0 ? sign * Infinity : NaN;
  return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15);
}

function smoothstep(edge0, edge1, value) {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

const TRANSMITTANCE_WIDTH = 512;
const TRANSMITTANCE_HEIGHT = 128;
const SKY_VIEW_WIDTH = 1536;
const SKY_VIEW_HEIGHT = 768;
const SKY_VIEW_INTEGRATION_STEPS = 96;
const MULTI_WIDTH = 128;
const MULTI_HEIGHT = 64;
const MULTI_DIRECTION_SAMPLES = 48;
const MULTI_PATH_STEPS = 12;

function validateSkyPixels(data, width, height) {
  let positive = 0;
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    if (data[offset + 3] !== 0x3c00) {
      throw new Error("Atmosphere LUT alpha channel did not preserve its opaque sentinel.");
    }
    const channels = [
      halfToFloat(data[offset]),
      halfToFloat(data[offset + 1]),
      halfToFloat(data[offset + 2])
    ];
    if (channels.some((value) => !Number.isFinite(value) || value < 0)) {
      throw new Error("Atmosphere LUT produced invalid linear HDR radiance.");
    }
    if (channels.some((value) => value > 1e-6)) positive += 1;
  }
  if (positive === 0) throw new Error("Atmosphere LUT produced no positive radiance.");
  return positive;
}

export class AtmosphereValidationPlugin {
  constructor() {
    this.name = "physical-atmosphere-lut-validation";
    this.dependencies = ["wgsl-shader-validation"];
    this.lut = null;
    this.multiScattering = null;
    this.skyView = null;
    this.backgroundTexture = null;
    this.diffuseSH9 = null;
    this.engine = null;
    this.transmittanceTexture = null;
    this.multiScatteringTexture = null;
    this.updateQueue = Promise.resolve();
    this.disposed = false;
  }

  async initialize({ engine, device }) {
    this.engine = engine;
    this.lut = new AtmosphereTransmittanceLUT(device, { integrationSteps: 96 });
    this.transmittanceTexture = await this.lut.generate(TRANSMITTANCE_WIDTH, TRANSMITTANCE_HEIGHT);
    const transmittanceSamples = await this.lut.readback();
    if (transmittanceSamples.length !== TRANSMITTANCE_WIDTH * TRANSMITTANCE_HEIGHT * 4) {
      throw new Error("Atmosphere transmittance readback returned an invalid pixel count.");
    }
    let nonZeroTransmission = 0;
    for (let pixel = 0; pixel < TRANSMITTANCE_WIDTH * TRANSMITTANCE_HEIGHT; pixel += 1) {
      const offset = pixel * 4;
      if (transmittanceSamples[offset + 3] !== 0x3c00) {
        throw new Error("Atmosphere transmittance alpha channel did not preserve its opaque sentinel.");
      }
      for (let channel = 0; channel < 3; channel += 1) {
        const value = halfToFloat(transmittanceSamples[offset + channel]);
        if (!Number.isFinite(value) || value < 0 || value > 1.001) {
          throw new Error("Atmosphere transmittance LUT produced an invalid value.");
        }
        if (value > 0) nonZeroTransmission += 1;
      }
    }
    if (nonZeroTransmission === 0) throw new Error("Atmosphere LUT produced no transmitted light.");

    this.multiScattering = new AtmosphereMultiScatteringLUT(device, {}, {
      directionSamples: MULTI_DIRECTION_SAMPLES,
      pathSteps: MULTI_PATH_STEPS
    });
    this.multiScatteringTexture = await this.multiScattering.generate(
      this.transmittanceTexture, MULTI_WIDTH, MULTI_HEIGHT
    );
    const multiSamples = await this.multiScattering.readback();
    validateSkyPixels(multiSamples, MULTI_WIDTH, MULTI_HEIGHT);

    this.skyView = new AtmosphereSkyViewLUT(device, {}, {
      integrationSteps: SKY_VIEW_INTEGRATION_STEPS,
      solarSpectrum: solarSpectrumToLinearSRGB({ solarElevationRadians: Math.asin(0.92) })
    });
    const skyTexture = await this.skyView.generate(
      this.transmittanceTexture,
      this.multiScatteringTexture,
      SKY_VIEW_WIDTH,
      SKY_VIEW_HEIGHT
    );
    const skySamples = await this.skyView.readback();
    const positiveSkyPixels = validateSkyPixels(skySamples, SKY_VIEW_WIDTH, SKY_VIEW_HEIGHT);

    this.backgroundTexture = new DataTexture(
      skySamples, SKY_VIEW_WIDTH, SKY_VIEW_HEIGHT, RGBAFormat, HalfFloatType
    );
    this.backgroundTexture.mapping = EquirectangularReflectionMapping;
    this.backgroundTexture.colorSpace = NoColorSpace;
    this.backgroundTexture.flipY = true;
    this.backgroundTexture.minFilter = LinearFilter;
    this.backgroundTexture.magFilter = LinearFilter;
    this.backgroundTexture.wrapS = RepeatWrapping;
    this.backgroundTexture.wrapT = ClampToEdgeWrapping;
    this.backgroundTexture.generateMipmaps = false;
    this.backgroundTexture.needsUpdate = true;

    this.#publishSky(engine, skyTexture, skySamples);
    engine.atmosphereTransmittanceLUT = this.transmittanceTexture;
    engine.atmosphereMultiScatteringLUT = this.multiScatteringTexture;
    engine.atmosphereValidation = Object.freeze({
      passed: true,
      transmittanceWidth: TRANSMITTANCE_WIDTH,
      transmittanceHeight: TRANSMITTANCE_HEIGHT,
      multipleScatteringWidth: MULTI_WIDTH,
      multipleScatteringHeight: MULTI_HEIGHT,
      multipleScatteringDirections: MULTI_DIRECTION_SAMPLES,
      multipleScatteringPathSteps: MULTI_PATH_STEPS,
      skyWidth: SKY_VIEW_WIDTH,
      skyHeight: SKY_VIEW_HEIGHT,
      integrationSteps: SKY_VIEW_INTEGRATION_STEPS,
      diffuseSH9CoefficientCount: 27,
      transmittedChannels: nonZeroTransmission,
      positiveSkyPixels
    });

    engine.setAtmosphereParameters = (options = {}) => this.setAtmosphereParameters(options);
    engine.setAtmosphereTimeOfDay = (hours, {
      latitude = 35.68, dayOfYear = 172, moonPhase, ...skyOptions
    } = {}) => this.setAtmosphereParameters({
      ...skyOptions,
      sunDirection: calculateSolarDirection(hours, latitude, dayOfYear),
      timeSeconds: skyOptions.timeSeconds ?? (hours * 3600 + dayOfYear * 86400),
      ...(moonPhase === undefined ? {} : { moonPhase })
    });
    engine.updateAtmosphereLighting = () => this.#updateLighting();
    engine.atmosphereParameters = this.skyView.options;
  }

  #publishSky(engine, skyTexture, skySamples) {
    const diffuseSH9 = projectEquirectangularToSH9(
      skySamples,
      SKY_VIEW_WIDTH,
      SKY_VIEW_HEIGHT,
      { channels: 4, encoding: "float16" }
    );
    if (this.backgroundTexture) {
      this.backgroundTexture.image.data = skySamples;
      this.backgroundTexture.needsUpdate = true;
    }
    engine.atmosphereSkyViewLUT = skyTexture;
    engine.atmosphereBackgroundTexture = this.backgroundTexture;
    this.diffuseSH9 = diffuseSH9;
    engine.atmosphereDiffuseSH9 = diffuseSH9.toFloat32Array();
    // The same sky solution drives PMREM/PBR in the renderer and SH9 sampling
    // for DDGI ray misses, light baking and other low-frequency consumers.
    // Do not add this SH9 again on top of scene.environment: PMREM already
    // contributes the environment's diffuse and specular lobes to PBR.
    engine.sampleAtmosphereRadiance = (direction) => this.diffuseSH9.evaluateRadiance(direction);
    engine.sampleAtmosphereIrradiance = (normal) => this.diffuseSH9.evaluateIrradiance(normal);
  }

  #updateLighting() {
    const engine = this.engine;
    if (!engine?.atmosphereLighting || !this.skyView) return false;
    const { sunDirection, solarIrradiance, moonPhase } = this.skyView.options;
    const elevation = sunDirection[1];
    const solarScale = solarIrradiance / 20;
    const day = smoothstep(-0.12, 0.1, elevation);
    const night = 1 - smoothstep(-0.2, -0.04, elevation);
    const solarColor = new Color().setRGB(
      ...this.skyView.options.solarSpectrum,
      LinearSRGBColorSpace
    );
    engine.atmosphereLighting.setSunDirection(
      sunDirection,
      3.6 * day * solarScale,
      solarColor,
      0.06 * night * (0.5 - 0.5 * Math.cos(moonPhase * Math.PI * 2)),
      calculateMoonDirection(sunDirection, moonPhase)
    );
    return true;
  }

  async setAtmosphereParameters(options = {}) {
    if (this.disposed) throw new Error("Atmosphere system has been disposed.");
    if (!this.skyView || !this.engine) throw new Error("Atmosphere system is not initialized.");
    if (!options || typeof options !== "object" || Array.isArray(options)) {
      throw new TypeError("Atmosphere parameter update must be an object.");
    }
    const operation = async () => {
      const previousOptions = this.skyView.options;
      const previousMultiOptions = this.multiScattering.options;
      const previousSamples = this.backgroundTexture?.image?.data;
      const previousSH9 = this.diffuseSH9;
      const previousPublishedSH9 = this.engine.atmosphereDiffuseSH9;
      try {
        const updateOptions = { ...options };
        if (updateOptions.sunDirection !== undefined && updateOptions.solarSpectrum === undefined) {
          const direction = normalizeSunDirection(updateOptions.sunDirection);
          updateOptions.solarSpectrum = solarSpectrumToLinearSRGB({
            solarElevationRadians: Math.asin(direction[1])
          });
        }
        const validated = this.skyView.setOptions(updateOptions);
        const multiScatteringChanged =
          validated.solarIrradiance !== previousMultiOptions.solarIrradiance ||
          validated.mieG !== previousMultiOptions.mieG;
        if (multiScatteringChanged) {
          this.multiScattering.setOptions({
            solarIrradiance: validated.solarIrradiance,
            mieG: validated.mieG
          });
          this.multiScatteringTexture = await this.multiScattering.generate(
            this.transmittanceTexture,
            MULTI_WIDTH,
            MULTI_HEIGHT
          );
          validateSkyPixels(await this.multiScattering.readback(), MULTI_WIDTH, MULTI_HEIGHT);
        }
        const skyTexture = await this.skyView.generate(
          this.transmittanceTexture,
          this.multiScatteringTexture,
          SKY_VIEW_WIDTH,
          SKY_VIEW_HEIGHT
        );
        const samples = await this.skyView.readback();
        validateSkyPixels(samples, SKY_VIEW_WIDTH, SKY_VIEW_HEIGHT);
        this.#publishSky(this.engine, skyTexture, samples);
        this.engine.atmosphereParameters = validated;
        this.#updateLighting();
        this.engine.atmosphereRefreshEnvironment?.();
        return validated;
      } catch (error) {
        // Restore published CPU state and regenerate the previous multiple-scattering
        // field if its parameters were changed before a later stage failed.
        this.skyView.options = previousOptions;
        if (this.multiScattering.options !== previousMultiOptions) {
          this.multiScattering.setOptions(previousMultiOptions);
          try {
            this.multiScatteringTexture = await this.multiScattering.generate(
              this.transmittanceTexture,
              MULTI_WIDTH,
              MULTI_HEIGHT
            );
          } catch (restoreError) {
            throw new AggregateError([error, restoreError], "Atmosphere update failed and the previous multiple-scattering LUT could not be restored.");
          }
        }
        if (previousSamples && this.backgroundTexture) {
          this.backgroundTexture.image.data = previousSamples;
          this.backgroundTexture.needsUpdate = true;
          this.diffuseSH9 = previousSH9;
          this.engine.atmosphereDiffuseSH9 = previousPublishedSH9;
          this.engine.sampleAtmosphereRadiance = (direction) => this.diffuseSH9.evaluateRadiance(direction);
          this.engine.sampleAtmosphereIrradiance = (normal) => this.diffuseSH9.evaluateIrradiance(normal);
          this.#updateLighting();
        }
        throw error;
      }
    };
    this.updateQueue = this.updateQueue.then(operation, operation);
    return this.updateQueue;
  }

  async dispose({ engine }) {
    if (this.disposed) return;
    this.disposed = true;
    // Parameter changes generate multiple GPU LUTs asynchronously. Drain all
    // operations queued before disposal before releasing their device resources.
    try { await this.updateQueue; }
    catch (error) {
      console.error("GGE atmosphere update failed while draining before disposal:", error);
    }
    this.backgroundTexture?.dispose();
    this.backgroundTexture = null;
    this.skyView?.dispose();
    this.skyView = null;
    this.multiScattering?.dispose();
    this.multiScattering = null;
    this.lut?.dispose();
    this.lut = null;
    this.transmittanceTexture = null;
    this.multiScatteringTexture = null;
    engine.setAtmosphereParameters = null;
    engine.setAtmosphereTimeOfDay = null;
    engine.updateAtmosphereLighting = null;
    engine.atmosphereParameters = null;
    engine.atmosphereSkyViewLUT = null;
    engine.atmosphereMultiScatteringLUT = null;
    engine.atmosphereBackgroundTexture = null;
    engine.atmosphereTransmittanceLUT = null;
    engine.atmosphereDiffuseSH9 = null;
    engine.sampleAtmosphereRadiance = null;
    engine.sampleAtmosphereIrradiance = null;
    engine.atmosphereValidation = null;
    this.diffuseSH9 = null;
    this.engine = null;
  }
}
