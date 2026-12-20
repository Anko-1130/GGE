import {
  NoToneMapping,
  PCFSoftShadowMap,
  SRGBColorSpace,
  WebGLRenderer
} from "three";
import { describeWebGLCapabilities } from "./WebGLCapabilities.js";

/**
 * Creates GGE's native WebGL2 backend.
 *
 * This backend is deliberately independent of StrictWebGPURenderer: it owns
 * its own WebGL context, renderer state and capability profile. It does not
 * translate WebGPU commands, WGSL, GPUDevice resources or render graphs.
 */
export function createStrictWebGLRenderer({
  powerPreference = "high-performance",
  antialias = true,
  onContextLost = () => {},
  onContextRestored = () => {}
} = {}) {
  if (!globalThis.document?.createElement) {
    throw new Error("WebGL2 initialization requires a browser document.");
  }

  const canvas = document.createElement("canvas");
  let context = null;
  try {
    context = canvas.getContext("webgl2", {
      alpha: false,
      antialias,
      depth: true,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference,
      failIfMajorPerformanceCaveat: false
    });
  } catch (error) {
    throw new Error(`GGE could not create a WebGL2 context: ${error.message}`, { cause: error });
  }
  if (!context) {
    throw new Error("WebGL 2 is unavailable: the browser did not provide a WebGL2 context.");
  }

  let renderer;
  try {
    renderer = new WebGLRenderer({
      canvas,
      context,
      alpha: false,
      antialias,
      powerPreference,
      depth: true,
      stencil: false,
      preserveDrawingBuffer: false
    });
    if (renderer.capabilities?.isWebGL2 !== true) {
      throw new Error("GGE requires a genuine WebGL 2 renderer context.");
    }
    // Aggregate counters from all scene, bloom and output passes so the
    // first real frame can be checked instead of reporting only the last pass.
    renderer.info.autoReset = false;
    renderer.outputColorSpace = SRGBColorSpace;
    // The backend's HDR/output pipeline owns display rendering. Do not apply
    // a second renderer tone map before that pipeline.
    renderer.toneMapping = NoToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFSoftShadowMap;
  } catch (error) {
    renderer?.dispose();
    context.getExtension("WEBGL_lose_context")?.loseContext();
    throw new Error(`GGE WebGL2 renderer initialization failed: ${error.message}`, { cause: error });
  }

  const handleContextLost = (event) => {
    event.preventDefault();
    onContextLost(event);
  };
  const handleContextRestored = (event) => onContextRestored(event);
  canvas.addEventListener("webglcontextlost", handleContextLost, false);
  canvas.addEventListener("webglcontextrestored", handleContextRestored, false);

  const capabilities = describeWebGLCapabilities(context, renderer.capabilities);
  let disposed = false;

  return Object.freeze({
    adapter: null,
    device: null,
    context,
    renderer,
    capabilities,
    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener("webglcontextlost", handleContextLost, false);
      canvas.removeEventListener("webglcontextrestored", handleContextRestored, false);
      renderer.dispose();
      context.getExtension("WEBGL_lose_context")?.loseContext();
    }
  });
}
