import {
  HalfFloatType,
  LinearFilter,
  NoColorSpace,
  GLSL3,
  Matrix4,
  MeshBasicMaterial,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  WebGLRenderTarget
} from "three";

export const WEBGL_MOTION_VECTOR_FRAGMENT = `precision highp float;
in vec4 vGGEPreviousClipPosition;
in float vGGEMotionValid;
uniform vec2 uGGEResolution;
out vec4 fragColor;
void main() {
  if (vGGEMotionValid < 0.5 || abs(vGGEPreviousClipPosition.w) < 1e-6) {
    fragColor = vec4(0.0);
    return;
  }
  vec2 currentNDC = (gl_FragCoord.xy / uGGEResolution) * 2.0 - 1.0;
  vec2 previousNDC =
    vGGEPreviousClipPosition.xy / vGGEPreviousClipPosition.w;
  vec2 velocityPixels = (currentNDC - previousNDC) * uGGEResolution * 0.5;
  fragColor = vec4(velocityPixels, 1.0, 1.0);
}`;

function createMotionTarget(width, height) {
  const target = new WebGLRenderTarget(width, height, {
    format: RGBAFormat,
    type: HalfFloatType,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    samples: 0,
    generateMipmaps: false
  });
  target.texture.name = "GGE WebGL Motion Vectors RGBA16F / Pixel Units";
  target.texture.colorSpace = NoColorSpace;
  target.texture.generateMipmaps = false;
  target.texture.flipY = false;
  return target;
}

export function injectWebGLMotionVectorShader(shader) {
  const commonMarker = "#include <common>";
  const projectMarker = "#include <project_vertex>";
  const outputMarker = "#include <opaque_fragment>";
  if (!shader.vertexShader.includes(commonMarker) ||
      !shader.vertexShader.includes(projectMarker) ||
      !shader.fragmentShader.includes(commonMarker) ||
      !shader.fragmentShader.includes(outputMarker)) {
    throw new Error("WebGL motion vector shader could not locate required MeshBasicMaterial chunks.");
  }

  shader.vertexShader = shader.vertexShader.replace(
    commonMarker,
    commonMarker + `
uniform mat4 ggePreviousViewProjection;
uniform mat4 ggePreviousModelMatrix;
uniform float ggeMotionValid;
varying vec4 vGGEPreviousClipPosition;
varying float vGGEMotionValid;
`
  );
  shader.vertexShader = shader.vertexShader.replace(
    projectMarker,
    projectMarker + `
vec4 ggeCurrentClipPosition = gl_Position;
vec4 ggePreviousClipPosition =
  ggePreviousViewProjection * ggePreviousModelMatrix * vec4(transformed, 1.0);
bool ggeClipPositionsValid =
  abs(ggeCurrentClipPosition.w) > 1e-6 &&
  abs(ggePreviousClipPosition.w) > 1e-6;
vGGEPreviousClipPosition = ggePreviousClipPosition;
vGGEMotionValid = ggeMotionValid * float(ggeClipPositionsValid);
`
  );

  shader.fragmentShader = shader.fragmentShader.replace(
    commonMarker,
    commonMarker + `
varying vec4 vGGEPreviousClipPosition;
varying float vGGEMotionValid;
uniform vec2 uGGEResolution;
`
  );
  shader.fragmentShader = shader.fragmentShader.replace(
    outputMarker,
    `
if (vGGEMotionValid < 0.5 || abs(vGGEPreviousClipPosition.w) < 1e-6) {
  gl_FragColor = vec4(0.0);
} else {
  vec2 currentNDC = (gl_FragCoord.xy / uGGEResolution) * 2.0 - 1.0;
  vec2 previousNDC =
    vGGEPreviousClipPosition.xy / vGGEPreviousClipPosition.w;
  vec2 velocityPixels = (currentNDC - previousNDC) * uGGEResolution * 0.5;
  gl_FragColor = vec4(velocityPixels, 1.0, 1.0);
}
`
  );
}

/**
 * Full-resolution WebGL motion-vector producer for rigid object motion and
 * camera motion. It tracks previous object-world and camera view-projection
 * matrices without reducing render resolution or precision.
 *
 * Skinned, morph-target, batched and instanced objects are explicitly marked
 * invalid until their previous deformation/instance state is provided; zero
 * motion is never falsely reported as correct motion for those paths.
 */
export class WebGLMotionVectorPass {
  constructor(renderer) {
    if (!renderer?.isWebGLRenderer) {
      throw new TypeError("WebGLMotionVectorPass requires a WebGLRenderer.");
    }
    if (!renderer.getContext().getExtension("EXT_color_buffer_float")) {
      throw new Error("WebGL motion vectors require EXT_color_buffer_float for RGBA16F storage.");
    }
    this.renderer = renderer;
    this.target = null;
    this.width = 0;
    this.height = 0;
    this.valid = false;
    this.previousViewProjection = new Matrix4();
    this.currentViewProjection = new Matrix4();
    this.previousWorldMatrices = new WeakMap();
    this.shaderRefs = new Set();
    this.attachedObjects = new Set();
    this.originalHooks = new Map();
    this.freshObjects = new Set();
    this.sceneReference = null;
    this.sceneRootChildCount = -1;
    this.sceneStructureDirty = true;
    this.disposed = false;
    this.initialized = false;

    this.material = new MeshBasicMaterial({ color: 0xffffff });
    this.material.toneMapped = false;
    this.material.depthTest = true;
    this.material.depthWrite = true;
    this.material.onBeforeCompile = (shader) => {
      injectWebGLMotionVectorShader(shader);
      shader.uniforms.ggePreviousViewProjection = {
        value: this.previousViewProjection
      };
      shader.uniforms.ggePreviousModelMatrix = {
        value: new Matrix4()
      };
      shader.uniforms.ggeMotionValid = { value: 0 };
      shader.uniforms.uGGEResolution = {
        value: [Math.max(1, this.width), Math.max(1, this.height)]
      };
      this.shaderRefs.add(shader);
    };
    const previousKey = this.material.customProgramCacheKey.bind(this.material);
    this.material.customProgramCacheKey = () =>
      previousKey() + ":gge-webgl-motion-vectors-v1";

    this.camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  #assertActive() {
    if (this.disposed) throw new Error("WebGLMotionVectorPass has been disposed.");
  }

  #isSupportedObject(object) {
    if (!object?.isObject3D || !object.geometry) return false;
    if (object.isSkinnedMesh || object.isInstancedMesh || object.isBatchedMesh) return false;
    if (object.morphTargetInfluences) return false;
    return true;
  }

  #attachObject(object) {
    if (this.attachedObjects.has(object)) return;
    const previousBefore = object.onBeforeRender;
    const previousAfter = object.onAfterRender;
    const pass = this;
    object.onBeforeRender = function (renderer, scene, camera, geometry, material, group) {
      previousBefore?.call(this, renderer, scene, camera, geometry, material, group);
      const previousWorld = pass.previousWorldMatrices.get(this);
      const motionValid = pass.valid && previousWorld &&
        !pass.freshObjects.has(this) && pass.#isSupportedObject(this);
      for (const shader of pass.shaderRefs) {
        shader.uniforms.ggePreviousViewProjection.value.copy(
          pass.valid ? pass.previousViewProjection : pass.currentViewProjection
        );
        shader.uniforms.ggePreviousModelMatrix.value.copy(
          previousWorld || this.matrixWorld
        );
        shader.uniforms.ggeMotionValid.value = motionValid ? 1 : 0;
        shader.uniforms.uGGEResolution.value[0] = pass.width;
        shader.uniforms.uGGEResolution.value[1] = pass.height;
      }
    };
    object.onAfterRender = function (renderer, scene, camera, geometry, material, group) {
      previousAfter?.call(this, renderer, scene, camera, geometry, material, group);
    };
    this.attachedObjects.add(object);
    object.updateWorldMatrix?.(true, false);
    this.originalHooks.set(object, {
      before: previousBefore,
      after: previousAfter
    });
    this.previousWorldMatrices.set(object, new Matrix4().copy(object.matrixWorld));
    this.freshObjects.add(object);
  }

  #syncSceneObjects(scene) {
    if (this.sceneReference !== scene) {
      this.sceneReference = scene;
      this.sceneRootChildCount = -1;
      this.sceneStructureDirty = true;
      this.valid = false;
    }
    if (!this.sceneStructureDirty && this.sceneRootChildCount === scene.children.length) {
      return false;
    }
    const currentObjects = new Set();
    scene.traverse(object => {
      if (object.isMesh || object.isLine || object.isPoints) {
        currentObjects.add(object);
        this.#attachObject(object);
      }
    });
    for (const object of this.attachedObjects) {
      if (currentObjects.has(object)) continue;
      const hooks = this.originalHooks.get(object);
      if (hooks) {
        object.onBeforeRender = hooks.before;
        object.onAfterRender = hooks.after;
        this.originalHooks.delete(object);
      }
      this.freshObjects.delete(object);
      this.attachedObjects.delete(object);
    }
    this.sceneRootChildCount = scene.children.length;
    this.sceneStructureDirty = false;
    return true;
  }

  #allocate(width, height) {
    const replacement = createMotionTarget(width, height);
    const renderer = this.renderer;
    const previous = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(replacement);
      const gl = renderer.getContext();
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(
          "WebGL motion-vector framebuffer is incomplete (0x" +
          Number(status).toString(16) + ")."
        );
      }
    } catch (error) {
      replacement.dispose();
      throw error;
    } finally {
      renderer.setRenderTarget(previous);
    }
    const old = this.target;
    this.target = replacement;
    this.width = width;
    this.height = height;
    this.valid = false;
    old?.dispose();
  }

  resize(width, height) {
    this.#assertActive();
    if (!Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1) {
      throw new RangeError("WebGL motion-vector dimensions must be positive safe integers.");
    }
    if (width === this.width && height === this.height) return false;
    this.#allocate(width, height);
    return true;
  }

  invalidate() {
    this.#assertActive();
    this.valid = false;
    this.previousWorldMatrices = new WeakMap();
    this.freshObjects = new Set(this.attachedObjects);
  }

  /**
   * Notify the pass after nested scene-graph additions/removals. Root-level
   * child-count changes are detected automatically; explicit notification
   * avoids traversing the full scene graph on every rendered frame.
   */
  markSceneDirty() {
    this.#assertActive();
    this.sceneStructureDirty = true;
    this.valid = false;
  }

  async initialize(scene, camera) {
    this.#assertActive();
    if (this.initialized) return this;
    if (!scene?.isScene || !camera?.isCamera) {
      throw new TypeError("WebGL motion-vector initialization requires a Scene and Camera.");
    }
    this.#syncSceneObjects(scene);
    const previousOverride = scene.overrideMaterial;
    try {
      scene.overrideMaterial = this.material;
      if (typeof this.renderer.compileAsync === "function") {
        await this.renderer.compileAsync(scene, camera);
      } else {
        this.renderer.compile(scene, camera);
      }
    } finally {
      scene.overrideMaterial = previousOverride;
    }
    this.#assertActive();
    this.initialized = true;
    return this;
  }

  async render(scene, camera, width, height) {
    this.#assertActive();
    if (!scene?.isScene || !camera?.isCamera) {
      throw new TypeError("WebGL motion-vector rendering requires a Scene and Camera.");
    }
    if (!Number.isSafeInteger(width) || width < 1 ||
        !Number.isSafeInteger(height) || height < 1) {
      throw new RangeError("WebGL motion-vector dimensions must be positive safe integers.");
    }
    this.resize(width, height);
    await this.initialize(scene, camera);
    this.#syncSceneObjects(scene);

    camera.updateMatrixWorld();
    this.currentViewProjection.multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse
    );
    if (!this.valid) this.previousViewProjection.copy(this.currentViewProjection);

    const previousOverride = scene.overrideMaterial;
    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    const previousShadowAutoUpdate = renderer.shadowMap.autoUpdate;
    try {
      scene.overrideMaterial = this.material;
      renderer.autoClear = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.setRenderTarget(this.target);
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
    } finally {
      scene.overrideMaterial = previousOverride;
      renderer.shadowMap.autoUpdate = previousShadowAutoUpdate;
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }

    // Advance world-matrix history for every object, including objects culled
    // from this frame. Otherwise an object that re-enters the frustum would
    // reuse a stale transform and produce invalid temporal reprojection.
    scene.updateMatrixWorld(true);
    for (const object of this.attachedObjects) {
      let previous = this.previousWorldMatrices.get(object);
      if (!previous) {
        previous = new Matrix4();
        this.previousWorldMatrices.set(object, previous);
      }
      previous.copy(object.matrixWorld);
      this.freshObjects.delete(object);
    }
    this.previousViewProjection.copy(this.currentViewProjection);
    this.valid = true;
    return this.target.texture;
  }

  get motionTexture() {
    this.#assertActive();
    return this.target?.texture ?? null;
  }

  dispose() {
    if (this.disposed) return;
    for (const object of this.attachedObjects) {
      const hooks = this.originalHooks.get(object);
      if (hooks) {
        object.onBeforeRender = hooks.before;
        object.onAfterRender = hooks.after;
        this.originalHooks.delete(object);
      }
    }
    this.attachedObjects.clear();
    this.originalHooks.clear();
    this.freshObjects.clear();
    this.shaderRefs.clear();
    this.sceneReference = null;
    this.sceneRootChildCount = -1;
    this.sceneStructureDirty = true;
    this.target?.dispose();
    this.material.dispose();
    this.renderer = null;
    this.target = null;
    this.disposed = true;
    this.initialized = false;
    this.valid = false;
  }
}
