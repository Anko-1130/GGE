import {
  ClampToEdgeWrapping, ExternalTexture, HalfFloatType, LinearFilter,
  LinearSRGBColorSpace, NoColorSpace, NoToneMapping, RenderPipeline, RGBAFormat
} from "three/webgpu";
import { Fn, abs, builtinAOContext, clamp, context, float, log, luminance, max, mrt, normalView, output, pass, screenUV, texture, texture3D, vec2, vec3, vec4 } from "three/tsl";
import { ao } from "three/addons/tsl/display/GTAONode.js";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { dof } from "three/addons/tsl/display/DepthOfFieldNode.js";
import { lensflare } from "three/addons/tsl/display/LensflareNode.js";
import { chromaticAberration } from "three/addons/tsl/display/ChromaticAberrationNode.js";
import { createPhysicalCameraModel, createChromaticAiryPSFKernel } from "../Optics/PhysicalCameraModel.js";
import { createAiryKernelTexture, createAiryDiffractionNode } from "../Optics/AiryDiffractionNode.js";
import { createLensGhostLUT } from "../Optics/LensSystem.js";
import { createLensGhostTextures, createPhysicalLensGhostNode } from "../Optics/PhysicalLensGhostNode.js";
import { createHDRPipelineConfig } from "./HDRPipelineConfig.js";
import { createACES2OutputNode } from "../Color/ACES2OutputNode.js";

function sceneHasRenderableMeshes(scene) {
  let found = false;
  scene.traverse(object => {
    if (!found && object.isMesh && object.geometry && object.visible && !object.userData?.ggeEnvironment) {
      found = true;
    }
  });
  return found;
}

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
  constructor(renderer, scene, camera, options = {}, ddgiMaterialBridge = null, froxelBinding = null, pathTracingBinding = null, indirectLightingBindings = []) {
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
    this.contactAOEnabled = typeof scene.userData?.ggeContactAOEnabled === "boolean"
      ? scene.userData.ggeContactAOEnabled
      : sceneHasRenderableMeshes(scene);
    this.ddgiMaterialBridge = ddgiMaterialBridge;
    this.froxelBinding = froxelBinding;
    this.pathTracingBinding = pathTracingBinding;
    this.indirectLightingBindings = Array.isArray(indirectLightingBindings)
      ? indirectLightingBindings
      : indirectLightingBindings ? [indirectLightingBindings] : [];
    this.froxelTexture = null;
    this.pathTracingTexture = null;
    this.indirectLightingTextures = [];
    this.config = createHDRPipelineConfig(options);
    this.renderPipeline = null;
    this.depthNormalPass = null;
    this.contactShadowPass = null;
    this.scenePass = null;
    this.bloomPass = null;
    this.dofPass = null;
    this.lensFlarePass = null;
    this.airyKernelTexture = null;
    this.lensGhostTextures = [];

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
    // A mesh-free editor startup scene has no occluders, so do not allocate or
    // execute a depth/normal prepass and 16-sample AO kernel until geometry exists.
    this.depthNormalPass = null;
    this.contactShadowPass = null;
    if (this.contactAOEnabled) {
      this.depthNormalPass = pass(this.scene, this.camera);
      this.depthNormalPass.setMRT(mrt({ output: normalView }));
      this.contactShadowPass = ao(
        this.depthNormalPass.getTextureNode("depth"),
        this.depthNormalPass.getTextureNode("output"),
        this.camera
      );
      this.contactShadowPass.resolutionScale = 1;
      this.contactShadowPass.samples.value = 16;
      this.contactShadowPass.radius.value = 0.22;
      this.contactShadowPass.thickness.value = 1;
      this.contactShadowPass.scale.value = 1;
    }

    this.scenePass = pass(this.scene, this.camera);
    const aoContext = this.contactShadowPass
      ? builtinAOContext(this.contactShadowPass.getTextureNode().sample(screenUV).r).value
      : builtinAOContext(float(1)).value;
    this.scenePass.contextNode = context({
      ...aoContext,
      getGI: (inputNode, frameContext) =>
        this.ddgiMaterialBridge?.getGI(inputNode, frameContext) ?? inputNode
    });
    this.scenePass.setMRT(mrt({ output, bloomIntensity: float(0) }));
    const sceneColor = this.scenePass.getTextureNode("output");
    const bloomIntensity = this.scenePass.getTextureNode("bloomIntensity");
    const width = Math.max(1, this.renderer.domElement?.width || 1);
    const height = Math.max(1, this.renderer.domElement?.height || 1);
    let outputNode = sceneColor;

    if (this.pathTracingBinding) {
      const { texture: gpuTexture, width: sourceWidth, height: sourceHeight } = this.pathTracingBinding;
      if (!gpuTexture || !Number.isSafeInteger(sourceWidth) || sourceWidth < 1 ||
          !Number.isSafeInteger(sourceHeight) || sourceHeight < 1) {
        throw new TypeError("HDRPipeline path tracing binding must match the active viewport dimensions.");
      }
      const pathTexture = new ExternalTexture(gpuTexture);
      pathTexture.image = { data: null, width: sourceWidth, height: sourceHeight };
      pathTexture.format = RGBAFormat;
      pathTexture.type = HalfFloatType;
      pathTexture.colorSpace = NoColorSpace;
      pathTexture.minFilter = LinearFilter;
      pathTexture.magFilter = LinearFilter;
      pathTexture.wrapS = ClampToEdgeWrapping;
      pathTexture.wrapT = ClampToEdgeWrapping;
      this.pathTracingTexture = pathTexture;
      outputNode = texture(pathTexture).sample(screenUV);
    }

    if (this.indirectLightingBindings.length > 0) {
      let combinedIndirectRadiance = vec3(0, 0, 0);
      for (const binding of this.indirectLightingBindings) {
        const { texture: gpuTexture, width: sourceWidth, height: sourceHeight } = binding;
        if (!gpuTexture || !Number.isSafeInteger(sourceWidth) || sourceWidth < 1 ||
            !Number.isSafeInteger(sourceHeight) || sourceHeight < 1) {
          throw new TypeError("HDRPipeline indirect-lighting binding requires a valid HDR texture and dimensions.");
        }
        const indirectTexture = new ExternalTexture(gpuTexture);
        indirectTexture.image = { data: null, width: sourceWidth, height: sourceHeight };
        indirectTexture.format = RGBAFormat;
        indirectTexture.type = HalfFloatType;
        indirectTexture.colorSpace = NoColorSpace;
        indirectTexture.minFilter = LinearFilter;
        indirectTexture.magFilter = LinearFilter;
        indirectTexture.wrapS = ClampToEdgeWrapping;
        indirectTexture.wrapT = ClampToEdgeWrapping;
        this.indirectLightingTextures.push(indirectTexture);
        combinedIndirectRadiance = combinedIndirectRadiance.add(texture(indirectTexture).sample(screenUV).rgb);
      }
      outputNode = vec4(outputNode.rgb.add(combinedIndirectRadiance), outputNode.a);
    }

    if (this.froxelBinding) {
      const { texture: gpuTexture, grid } = this.froxelBinding;
      if (!gpuTexture || !grid || !Number.isSafeInteger(grid.columns) ||
          !Number.isSafeInteger(grid.rows) || !Number.isSafeInteger(grid.depthSlices) ||
          !Number.isFinite(grid.near) || !Number.isFinite(grid.far) || grid.far <= grid.near) {
        throw new TypeError("HDRPipeline froxel binding requires an integrated 3D texture and valid FroxelGrid.");
      }
      const volumeTexture = new ExternalTexture(gpuTexture);
      volumeTexture.isData3DTexture = true;
      volumeTexture.image = {
        data: null,
        width: grid.columns,
        height: grid.rows,
        depth: grid.depthSlices
      };
      volumeTexture.format = RGBAFormat;
      volumeTexture.type = HalfFloatType;
      volumeTexture.colorSpace = NoColorSpace;
      volumeTexture.minFilter = LinearFilter;
      volumeTexture.magFilter = LinearFilter;
      volumeTexture.wrapS = ClampToEdgeWrapping;
      volumeTexture.wrapT = ClampToEdgeWrapping;
      volumeTexture.wrapR = ClampToEdgeWrapping;
      this.froxelTexture = volumeTexture;
      const volume = texture3D(volumeTexture);
      const viewDepth = max(abs(this.scenePass.getViewZNode()), float(grid.near));
      const normalizedDepth = log(viewDepth.div(grid.near)).div(Math.log(grid.far / grid.near));
      const halfSlice = 0.5 / grid.depthSlices;
      const sliceUV = clamp(
        normalizedDepth,
        float(halfSlice),
        float(1 - halfSlice)
      );
      const tileScaleX = width / (grid.tileSize * grid.columns);
      const tileScaleY = height / (grid.tileSize * grid.rows);
      const volumeUV = vec3(
        screenUV.x.mul(tileScaleX),
        screenUV.y.mul(tileScaleY),
        sliceUV
      );
      const integrated = volume.sample(volumeUV);
      outputNode = vec4(
        integrated.rgb.add(outputNode.rgb.mul(clamp(integrated.a, float(0), float(1)))),
        outputNode.a
      );
    }

    if (this.config.optics.dof.enabled) {
      const cameraModel = createPhysicalCameraModel({
        ...this.config.optics.camera,
        imageHeightPixels: height
      });
      this.dofPass = dof(
        outputNode,
        this.scenePass.getViewZNode(),
        cameraModel.focusDistanceMeters,
        this.config.optics.dof.focalLengthRangeMeters,
        this.config.optics.dof.bokehScale * (2.8 / cameraModel.fNumber)
      );
      outputNode = this.dofPass;
    }

    if (this.config.optics.airy.enabled) {
      const cameraModel = createPhysicalCameraModel({
        ...this.config.optics.camera,
        imageHeightPixels: height
      });
      const kernel = createChromaticAiryPSFKernel(cameraModel, {
        wavelengthsNm: this.config.optics.airy.wavelengthsNm,
        extentInAiryRadii: this.config.optics.airy.extentInAiryRadii,
        maxRadiusPixels: this.config.optics.airy.maxRadiusPixels
      });
      this.airyKernelTexture = createAiryKernelTexture(kernel);
      outputNode = createAiryDiffractionNode(outputNode, this.airyKernelTexture, {
        width,
        height,
        radiusPixels: kernel.radiusPixels
      });
    }

    if (this.config.optics.lensSystem.enabled) {
      const prescription = this.config.optics.lensSystem;
      let horizontalFovRadians;
      let verticalFovRadians;
      if (this.camera.isPerspectiveCamera) {
        verticalFovRadians = this.camera.fov * Math.PI / 180;
        horizontalFovRadians = 2 * Math.atan(
          Math.tan(verticalFovRadians * 0.5) * (width / height)
        );
      } else {
        verticalFovRadians = 2 * Math.atan(
          prescription.sensorHeightMm / (2 * prescription.focalLengthMm)
        );
        horizontalFovRadians = 2 * Math.atan(
          prescription.sensorWidthMm / (2 * prescription.focalLengthMm)
        );
      }
      const lookup = createLensGhostLUT(prescription, {
        horizontalFovRadians,
        verticalFovRadians,
        wavelengthsNm: this.config.optics.airy.wavelengthsNm
      });
      this.lensGhostTextures = createLensGhostTextures(lookup);
      outputNode = createPhysicalLensGhostNode(outputNode, this.lensGhostTextures, {
        intensity: prescription.intensity
      });
    }

    const flareEnabled = this.config.optics.lensFlare.enabled;
    const hasBloomSources = (this.scene.userData?.ggeBloomSourceCount || 0) > 0;
    if ((this.config.bloom.enabled || flareEnabled) && hasBloomSources) {
      const bloomMask = this.pathTracingBinding ? float(1) : bloomIntensity;
      const bloomSource = vec4(outputNode.rgb.mul(bloomMask), float(0));
      this.bloomPass = bloom(
        bloomSource,
        this.config.bloom.enabled ? this.config.bloom.strength : 1,
        this.config.bloom.enabled ? this.config.bloom.radius : 0.6,
        flareEnabled
          ? Math.min(this.config.bloom.threshold, this.config.optics.lensFlare.threshold)
          : this.config.bloom.threshold
      );
      this.bloomPass.highPassFn = smoothHDRHighPass;
      this.bloomPass.smoothWidth.value = this.config.bloom.smoothWidth;
      this.bloomPass.setResolutionScale(
        this.config.bloom.enabled
          ? this.config.bloom.resolutionScale
          : 1 / this.config.optics.lensFlare.downSampleRatio
      );
      if (this.config.bloom.enabled) {
        outputNode = vec4(outputNode.rgb.add(this.bloomPass.rgb), outputNode.a);
      }
    }

    if (flareEnabled && hasBloomSources) {
      this.lensFlarePass = lensflare(this.bloomPass, {
        ghostTint: vec3(...this.config.optics.lensFlare.ghostTint),
        threshold: this.config.optics.lensFlare.threshold,
        ghostSamples: this.config.optics.lensFlare.ghostSamples,
        ghostSpacing: this.config.optics.lensFlare.ghostSpacing,
        ghostAttenuationFactor: this.config.optics.lensFlare.ghostAttenuationFactor,
        downSampleRatio: this.config.optics.lensFlare.downSampleRatio
      });
      outputNode = vec4(outputNode.rgb.add(this.lensFlarePass.rgb), outputNode.a);
    }

    if (this.config.optics.chromaticAberration.enabled) {
      outputNode = chromaticAberration(
        outputNode,
        this.config.optics.chromaticAberration.strength,
        vec2(0.5, 0.5),
        this.config.optics.chromaticAberration.scale
      );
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
    this.dofPass?.dispose?.();
    this.lensFlarePass?.dispose?.();
    this.airyKernelTexture?.dispose();
    for (const texture of this.lensGhostTextures) texture.dispose();
    this.froxelTexture?.dispose();
    this.pathTracingTexture?.dispose();
    for (const texture of this.indirectLightingTextures) texture.dispose();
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
    this.dofPass = null;
    this.lensFlarePass = null;
    this.airyKernelTexture = null;
    this.lensGhostTextures = [];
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