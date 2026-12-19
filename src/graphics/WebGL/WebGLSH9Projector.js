import {
  FloatType,
  GLSL3,
  LinearFilter,
  NoColorSpace,
  NearestFilter,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Mesh,
  WebGLRenderTarget
} from "three";
import { SphericalHarmonics9 } from "../GI/SphericalHarmonics9.js";

export const SH9_INITIAL_FRAGMENT = `precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tRadiance;
uniform ivec2 uSourceSize;
uniform int uCoefficient;
const float PI = 3.141592653589793;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  float y = float(pixel.y);
  float theta0 = PI * y / float(uSourceSize.y);
  float theta1 = PI * (y + 1.0) / float(uSourceSize.y);
  float polar = PI * (y + 0.5) / float(uSourceSize.y);
  float azimuth = ((float(pixel.x) + 0.5) / float(uSourceSize.x) - 0.5) * (2.0 * PI);
  float sinPolar = sin(polar);
  float directionX = sinPolar * cos(azimuth);
  float directionY = cos(polar);
  float directionZ = sinPolar * sin(azimuth);
  float solidAngle = (2.0 * PI / float(uSourceSize.x)) * (cos(theta0) - cos(theta1));

  float basis = 0.0;
  if (uCoefficient == 0) basis = 0.28209479177387814;
  else if (uCoefficient == 1) basis = 0.4886025119029199 * directionY;
  else if (uCoefficient == 2) basis = 0.4886025119029199 * directionZ;
  else if (uCoefficient == 3) basis = 0.4886025119029199 * directionX;
  else if (uCoefficient == 4) basis = 1.0925484305920792 * directionX * directionY;
  else if (uCoefficient == 5) basis = 1.0925484305920792 * directionY * directionZ;
  else if (uCoefficient == 6) basis = 0.31539156525252005 * (3.0 * directionZ * directionZ - 1.0);
  else if (uCoefficient == 7) basis = 1.0925484305920792 * directionX * directionZ;
  else if (uCoefficient == 8) basis = 0.5462742152960396 * (directionX * directionX - directionY * directionY);

  vec3 radiance = max(texelFetch(tRadiance, pixel, 0).rgb, vec3(0.0));
  fragColor = vec4(radiance * (basis * solidAngle), 0.0);
}`;

export const SH9_REDUCE_FRAGMENT = `precision highp float;
precision highp int;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D tInput;
uniform ivec2 uInputSize;
void main() {
  ivec2 destination = ivec2(gl_FragCoord.xy);
  ivec2 origin = destination * 2;
  vec4 sum = vec4(0.0);
  if (origin.x < uInputSize.x && origin.y < uInputSize.y) {
    sum += texelFetch(tInput, origin, 0);
  }
  if (origin.x + 1 < uInputSize.x && origin.y < uInputSize.y) {
    sum += texelFetch(tInput, origin + ivec2(1, 0), 0);
  }
  if (origin.x < uInputSize.x && origin.y + 1 < uInputSize.y) {
    sum += texelFetch(tInput, origin + ivec2(0, 1), 0);
  }
  if (origin.x + 1 < uInputSize.x && origin.y + 1 < uInputSize.y) {
    sum += texelFetch(tInput, origin + ivec2(1, 1), 0);
  }
  fragColor = sum;
}`;

export function createSH9ReductionLevels(width, height) {
  if (!Number.isSafeInteger(width) || width < 4 ||
      !Number.isSafeInteger(height) || height < 2) {
    throw new RangeError("SH9 source dimensions must be at least 4x2.");
  }
  const levels = [{ width, height }];
  while (width > 1 || height > 1) {
    width = Math.max(1, Math.ceil(width / 2));
    height = Math.max(1, Math.ceil(height / 2));
    levels.push({ width, height });
  }
  return Object.freeze(levels.map(level => Object.freeze(level)));
}

function createFloatTarget(width, height, name) {
  const target = new WebGLRenderTarget(width, height, {
    format: RGBAFormat,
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
  target.texture.flipY = false;
  target.texture.generateMipmaps = false;
  return target;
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

/**
 * Exact equirectangular SH9 projection through WebGL-native fragment passes.
 * Only the final nine RGB coefficient triplets are read back (108 bytes);
 * the full-resolution sky texture remains GPU-resident.
 */
export class WebGLSH9Projector {
  constructor(renderer, width, height) {
    if (!renderer?.isWebGLRenderer) {
      throw new TypeError("WebGLSH9Projector requires a WebGLRenderer.");
    }
    if (!renderer.getContext().getExtension("EXT_color_buffer_float")) {
      throw new Error("WebGL SH9 projection requires EXT_color_buffer_float.");
    }
    this.renderer = renderer;
    this.levels = createSH9ReductionLevels(width, height);
    this.disposed = false;

    this.targets = [];
    try {
      this.targets = this.levels.map((level, index) =>
        createFloatTarget(
          level.width,
          level.height,
          `GGE WebGL SH9 Reduction Level ${index}`
        )
      );
      this.initialMaterial = createMaterial(
        "GGE WebGL SH9 Equirectangular Projection / GLSL",
        SH9_INITIAL_FRAGMENT,
        {
          tRadiance: { value: null },
          uSourceSize: { value: [width, height] },
          uCoefficient: { value: 0 }
        }
      );
      this.reduceMaterial = createMaterial(
        "GGE WebGL SH9 Hierarchical Reduction / GLSL",
        SH9_REDUCE_FRAGMENT,
        {
          tInput: { value: null },
          uInputSize: { value: [width, height] }
        }
      );
      this.geometry = new PlaneGeometry(2, 2);
      this.scene = new Scene();
      this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
      this.mesh = new Mesh(this.geometry, this.initialMaterial);
      this.mesh.frustumCulled = false;
      this.scene.add(this.mesh);
      this.#validateFramebuffers();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  #validateFramebuffers() {
    const renderer = this.renderer;
    const gl = renderer.getContext();
    const previousTarget = renderer.getRenderTarget();
    try {
      for (const target of this.targets) {
        renderer.setRenderTarget(target);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (status !== gl.FRAMEBUFFER_COMPLETE) {
          throw new Error(
            `WebGL SH9 framebuffer "${target.texture.name}" is incomplete (0x${Number(status).toString(16)}).`
          );
        }
      }
    } finally {
      renderer.setRenderTarget(previousTarget);
    }
  }

  #render(material, target) {
    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    this.mesh.material = material;
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(target);
      renderer.clear(true, false, false);
      renderer.render(this.scene, this.camera);
    } finally {
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }
  }

  async project(radianceTarget) {
    if (this.disposed) throw new Error("WebGLSH9Projector has been disposed.");
    if (!radianceTarget?.isWebGLRenderTarget ||
        radianceTarget.width !== this.levels[0].width ||
        radianceTarget.height !== this.levels[0].height) {
      throw new TypeError("SH9 source must be a WebGLRenderTarget matching the configured equirectangular dimensions.");
    }

    if (typeof this.renderer.compileAsync === "function") {
      this.mesh.material = this.initialMaterial;
      await this.renderer.compileAsync(this.scene, this.camera);
      this.mesh.material = this.reduceMaterial;
      await this.renderer.compileAsync(this.scene, this.camera);
      this.mesh.material = this.initialMaterial;
    } else {
      this.mesh.material = this.initialMaterial;
      this.renderer.compile(this.scene, this.camera);
      this.mesh.material = this.reduceMaterial;
      this.renderer.compile(this.scene, this.camera);
      this.mesh.material = this.initialMaterial;
    }

    const coefficients = new SphericalHarmonics9();
    const readback = new Float32Array(4);
    this.initialMaterial.uniforms.tRadiance.value = radianceTarget.texture;
    this.reduceMaterial.uniforms.tInput.value = null;

    for (let coefficient = 0; coefficient < 9; coefficient += 1) {
      this.initialMaterial.uniforms.uCoefficient.value = coefficient;
      this.#render(this.initialMaterial, this.targets[0]);

      for (let level = 1; level < this.levels.length; level += 1) {
        const input = this.targets[level - 1];
        const output = this.targets[level];
        this.reduceMaterial.uniforms.tInput.value = input.texture;
        this.reduceMaterial.uniforms.uInputSize.value = [
          input.width,
          input.height
        ];
        this.#render(this.reduceMaterial, output);
      }

      const finalTarget = this.targets.at(-1);
      if (typeof this.renderer.readRenderTargetPixelsAsync === "function") {
        await this.renderer.readRenderTargetPixelsAsync(
          finalTarget,
          0, 0, 1, 1,
          readback
        );
      } else {
        this.renderer.readRenderTargetPixels(
          finalTarget,
          0, 0, 1, 1,
          readback
        );
      }
      coefficients.coefficients[coefficient * 3] = readback[0];
      coefficients.coefficients[coefficient * 3 + 1] = readback[1];
      coefficients.coefficients[coefficient * 3 + 2] = readback[2];
    }
    coefficients.totalWeight = 4 * Math.PI;
    return coefficients;
  }

  dispose() {
    if (this.disposed) return;
    for (const target of this.targets) target.dispose();
    this.initialMaterial?.dispose();
    this.reduceMaterial?.dispose();
    this.geometry?.dispose();
    this.scene?.clear();
    this.targets.length = 0;
    this.renderer = null;
    this.disposed = true;
  }
}
