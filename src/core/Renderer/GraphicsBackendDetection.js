const WEBGL2_REQUIRED_SAMPLES = 4;
const WEBGL2_REQUIRED_EXTENSION = "EXT_color_buffer_float";

function probeContext(documentObject, names, attributes = {}) {
  if (!documentObject?.createElement) {
    return { available: false, reason: "document-unavailable" };
  }
  const canvas = documentObject.createElement("canvas");
  let context = null;
  let selectedName = null;
  try {
    for (const name of names) {
      try {
        context = canvas.getContext(name, {
          alpha: false,
          antialias: true,
          depth: true,
          stencil: false,
          failIfMajorPerformanceCaveat: false,
          ...attributes
        });
      } catch {
        context = null;
      }
      if (context) {
        selectedName = name;
        break;
      }
    }
    if (!context) return { available: false, reason: "context-creation-failed" };

    const version = String(context.getParameter(context.VERSION) || "");
    const shadingLanguageVersion = String(
      context.getParameter(context.SHADING_LANGUAGE_VERSION) || ""
    );
    const maxTextureSize = Number(context.getParameter(context.MAX_TEXTURE_SIZE)) || 0;
    const extensions = {
      colorBufferFloat: Boolean(context.getExtension(WEBGL2_REQUIRED_EXTENSION)),
      halfFloatColorBuffer: Boolean(context.getExtension("EXT_color_buffer_half_float")),
      floatTexture: Boolean(context.getExtension("OES_texture_float")),
      halfFloatTexture: Boolean(context.getExtension("OES_texture_half_float")),
      anisotropicFiltering: Boolean(
        context.getExtension("EXT_texture_filter_anisotropic") ||
        context.getExtension("WEBKIT_EXT_texture_filter_anisotropic") ||
        context.getExtension("MOZ_EXT_texture_filter_anisotropic")
      )
    };
    const isWebGL2 = selectedName === "webgl2" &&
      typeof context.texStorage2D === "function" &&
      typeof context.createVertexArray === "function";
    const maxSamples = isWebGL2
      ? Number(context.getParameter(context.MAX_SAMPLES)) || 0
      : 0;
    const engineCompatible = isWebGL2 &&
      extensions.colorBufferFloat &&
      maxSamples >= WEBGL2_REQUIRED_SAMPLES &&
      maxTextureSize > 0;

    return {
      available: true,
      api: isWebGL2 ? "WebGL 2" : "WebGL 1",
      contextName: selectedName,
      version,
      shadingLanguageVersion,
      maxTextureSize,
      maxSamples,
      extensions: Object.freeze(extensions),
      engineCompatible,
      reason: engineCompatible
        ? null
        : isWebGL2
          ? "missing-required-hdr-capabilities"
          : "webgl1-runtime-not-implemented"
    };
  } finally {
    const lose = context?.getExtension?.("WEBGL_lose_context");
    lose?.loseContext?.();
  }
}

/**
 * Detects browser API availability separately from GGE runtime compatibility.
 * Context probes use temporary canvases and immediately release their contexts.
 */
export async function detectGraphicsBackends({
  navigatorObject = globalThis.navigator,
  documentObject = globalThis.document,
  requiredWebGLSamples = WEBGL2_REQUIRED_SAMPLES
} = {}) {
  if (!Number.isSafeInteger(requiredWebGLSamples) || requiredWebGLSamples < 0) {
    throw new RangeError("requiredWebGLSamples must be a non-negative safe integer.");
  }

  const gpu = navigatorObject?.gpu;
  let webgpu = {
    apiAvailable: Boolean(gpu && typeof gpu.requestAdapter === "function"),
    adapterAvailable: false,
    adapterFeatures: [],
    reason: null
  };
  if (webgpu.apiAvailable) {
    let adapter = null;
    try {
      adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    } catch (error) {
      webgpu.reason = error?.message || "adapter-request-failed";
    }
    if (!adapter) {
      try {
        adapter = await gpu.requestAdapter();
      } catch (error) {
        webgpu.reason ||= error?.message || "adapter-request-failed";
      }
    }
    webgpu = {
      ...webgpu,
      adapterAvailable: Boolean(adapter),
      adapterFeatures: adapter ? [...adapter.features].sort() : [],
      reason: adapter ? null : webgpu.reason || "no-adapter"
    };
  } else {
    webgpu.reason = "webgpu-api-unavailable";
  }

  const webgl2 = probeContext(documentObject, ["webgl2"]);
  if (webgl2.available) {
    webgl2.engineCompatible =
      webgl2.extensions.colorBufferFloat &&
      webgl2.maxSamples >= requiredWebGLSamples &&
      webgl2.maxTextureSize > 0;
    if (!webgl2.engineCompatible) webgl2.reason = "missing-required-hdr-capabilities";
  }

  const webgl1 = probeContext(documentObject, ["webgl", "experimental-webgl"]);
  return Object.freeze({
    webgpu: Object.freeze(webgpu),
    webgl2: Object.freeze(webgl2),
    webgl1: Object.freeze(webgl1),
    preferredBackend: webgpu.adapterAvailable
      ? "webgpu"
      : webgl2.engineCompatible
        ? "webgl2"
        : "unsupported"
  });
}

export function formatGraphicsBackendReport(report) {
  const state = value => value.available ? "available" : "unavailable";
  const webgl2Detail = report.webgl2.available
    ? `version=${report.webgl2.version}, maxSamples=${report.webgl2.maxSamples}, EXT_color_buffer_float=${report.webgl2.extensions.colorBufferFloat ? "yes" : "no"}`
    : report.webgl2.reason;
  const webgl1Detail = report.webgl1.available
    ? `version=${report.webgl1.version}`
    : report.webgl1.reason;
  return [
    `WebGPU: API ${report.webgpu.apiAvailable ? "available" : "unavailable"}, adapter ${state({ available: report.webgpu.adapterAvailable })}`,
    `WebGL 2: ${state(report.webgl2)}, GGE HDR ${report.webgl2.engineCompatible ? "compatible" : "incompatible"} (${webgl2Detail})`,
    `WebGL 1: ${state(report.webgl1)} (${webgl1Detail})`,
    `Selected backend: ${report.preferredBackend}`
  ].join(" | ");
}
