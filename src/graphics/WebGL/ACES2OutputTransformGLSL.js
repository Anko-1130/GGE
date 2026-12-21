import {
  DataTexture,
  FloatType,
  RGBAFormat,
  NearestFilter,
  NoColorSpace,
  GLSL3,
  ShaderMaterial,
  PlaneGeometry,
  Mesh,
  Scene,
  OrthographicCamera,
  Matrix3
} from "three";
import {
  ACES2_VERTEX_SHADER,
  ACES2_FRAGMENT_SHADER,
  createACES2GLSLParameters,
  createACES2GLSLUniforms
} from "./ACES2GLSLShader.js";

function matrix3(values) {
  if (!Array.isArray(values) || values.length !== 9 ||
      !values.every(Number.isFinite)) {
    throw new TypeError("ACES 2 GLSL matrix must contain nine finite values.");
  }
  // Academy matrices are exported as transposed row-major values so their
  // column-major GPU representation matches the WGSL implementation.
  return new Matrix3().fromArray(values);
}

function createLookupTexture(data, label) {
  const texture = new DataTexture(data, 362, 1, RGBAFormat, FloatType);
  texture.name = label;
  texture.minFilter = NearestFilter;
  texture.magFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.unpackAlignment = 1;
  texture.colorSpace = NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

/**
 * WebGL-native GLSL implementation of GGE's Academy ACES 2 output transform.
 * The target parameter generation is shared as CPU reference data; the GPU
 * program and table-texture data path are independent from the WebGPU compute
 * shader and its storage-buffer implementation.
 */
export class ACES2OutputTransformGLSL {
  constructor({ target = "rec709", exposure = 1 } = {}) {
    if (!Number.isFinite(exposure) || exposure < 0.01 || exposure > 32) {
      throw new RangeError("ACES 2 exposure must be finite and in [0.01, 32].");
    }
    this.target = target;
    this.disposed = false;
    const { generated, tables } = createACES2GLSLParameters(target);
    this.parameters = generated;
    this.gamutTexture = createLookupTexture(tables.gamut, "GGE ACES 2 GLSL Cusp and Hull Table");
    this.reachTexture = createLookupTexture(tables.reach, "GGE ACES 2 GLSL Reach-M Table");
    this.blackBloomTexture = new DataTexture(
      new Float32Array([0, 0, 0, 0]),
      1,
      1,
      RGBAFormat,
      FloatType
    );
    this.blackBloomTexture.name = "GGE WebGL Zero Bloom Radiance";
    this.blackBloomTexture.minFilter = NearestFilter;
    this.blackBloomTexture.magFilter = NearestFilter;
    this.blackBloomTexture.generateMipmaps = false;
    this.blackBloomTexture.flipY = false;
    this.blackBloomTexture.colorSpace = NoColorSpace;
    this.blackBloomTexture.needsUpdate = true;
    const uniforms = createACES2GLSLUniforms(generated, {
      gamut: this.gamutTexture,
      reach: this.reachTexture
    });
    uniforms.tBloom.value = this.blackBloomTexture;
    const matrixFields = [
      "uAp0ToAp1", "uAp1ToAp0", "uDisplayRgbFromLimitRgb",
      "uInputRgbToCam", "uInputCamToRgb", "uInputConeToAab", "uInputAabToCone",
      "uLimitRgbToCam", "uLimitCamToRgb", "uLimitConeToAab", "uLimitAabToCone"
    ];
    for (const field of matrixFields) {
      uniforms[field].value = matrix3(uniforms[field].value);
    }
    uniforms.uExposure.value = exposure;
    this.uniforms = uniforms;
    this.material = new ShaderMaterial({
      name: "GGE WebGL Academy ACES 2 Output Transform",
      glslVersion: GLSL3,
      uniforms,
      vertexShader: ACES2_VERTEX_SHADER,
      fragmentShader: ACES2_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      transparent: false,
      toneMapped: false,
      blending: 0
    });
    this.geometry = new PlaneGeometry(2, 2);
    this.scene = new Scene();
    // Keep the fullscreen primitive strictly inside the camera frustum.
    // A zero near plane with a camera coplanar to the quad is driver-sensitive
    // on some mobile WebGL2 implementations.
    this.camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    this.camera.position.z = 1;
    this.camera.updateMatrixWorld();
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  setExposure(exposure) {
    this.#assertActive();
    if (!Number.isFinite(exposure) || exposure < 0.01 || exposure > 32) {
      throw new RangeError("ACES 2 exposure must be finite and in [0.01, 32].");
    }
    this.uniforms.uExposure.value = exposure;
  }

  render(renderer, inputTexture, target = null, {
    bloomTexture = this.blackBloomTexture,
    bloomStrength = 0
  } = {}) {
    this.#assertActive();
    if (!renderer?.isWebGLRenderer) {
      throw new TypeError("ACES2OutputTransformGLSL requires a Three.js WebGLRenderer.");
    }
    if (!inputTexture?.isTexture) {
      throw new TypeError("ACES 2 GLSL output requires a scene-linear input texture.");
    }
    if (!bloomTexture?.isTexture) {
      throw new TypeError("ACES 2 GLSL output requires a valid bloom radiance texture.");
    }
    if (!Number.isFinite(bloomStrength) || bloomStrength < 0 || bloomStrength > 8) {
      throw new RangeError("ACES 2 bloom strength must be finite and in [0, 8].");
    }
    this.uniforms.tInput.value = inputTexture;
    this.uniforms.tBloom.value = bloomTexture;
    this.uniforms.uBloomStrength.value = bloomStrength;
    const previousTarget = renderer.getRenderTarget();
    const gl = renderer.getContext();
    const readErrors = () => {
      const errors = [];
      for (let index = 0; index < 16; index += 1) {
        const code = gl.getError();
        if (code === gl.NO_ERROR) break;
        errors.push("0x" + Number(code).toString(16));
      }
      return errors;
    };
    const staleErrors = readErrors();
    if (staleErrors.length) {
      throw new Error("ACES 2 output received pre-existing WebGL errors: " + staleErrors.join(", "));
    }
    const restorePreviousTarget = () => {
      renderer.setRenderTarget(previousTarget);
      const errors = readErrors();
      if (errors.length) {
        throw new Error("ACES 2 output framebuffer restoration failed: " + errors.join(", "));
      }
    };

    try {
      renderer.setRenderTarget(target);
    } catch (bindError) {
      try { restorePreviousTarget(); }
      catch (restoreError) {
        throw new AggregateError([bindError, restoreError],
          "ACES 2 output framebuffer binding failed and target restoration also failed.");
      }
      throw new Error("ACES 2 output framebuffer binding failed: " + bindError.message, { cause: bindError });
    }
    const bindErrors = readErrors();
    if (bindErrors.length) {
      const bindError = new Error("ACES 2 output framebuffer binding failed: " + bindErrors.join(", "));
      try { restorePreviousTarget(); }
      catch (restoreError) {
        throw new AggregateError([bindError, restoreError],
          "ACES 2 output framebuffer binding failed and target restoration also failed.");
      }
      throw bindError;
    }

    let drawError = null;
    try {
      renderer.render(this.scene, this.camera);
      const drawErrors = readErrors();
      if (drawErrors.length) {
        drawError = new Error("ACES 2 fullscreen draw failed: " + drawErrors.join(", "));
      }
    } catch (error) {
      drawError = error;
    }

    let restoreError = null;
    try { restorePreviousTarget(); }
    catch (error) { restoreError = error; }

    if (drawError && restoreError) {
      throw new AggregateError([drawError, restoreError],
        "ACES 2 fullscreen draw and framebuffer restoration both failed.");
    }
    if (drawError) throw drawError;
    if (restoreError) throw restoreError;
  }

  #assertActive() {
    if (this.disposed) throw new Error("ACES2OutputTransformGLSL has been disposed.");
  }

  dispose() {
    if (this.disposed) return;
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
    this.gamutTexture.dispose();
    this.reachTexture.dispose();
    this.blackBloomTexture.dispose();
    this.disposed = true;
  }
}
