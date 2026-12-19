const EXTENSIONS = Object.freeze({
  floatColorBuffer: "EXT_color_buffer_float",
  floatTextureLinear: "OES_texture_float_linear",
  halfFloatColorBuffer: "EXT_color_buffer_half_float",
  anisotropicFiltering: "EXT_texture_filter_anisotropic",
  parallelShaderCompile: "KHR_parallel_shader_compile",
  disjointTimerQuery: "EXT_disjoint_timer_query_webgl2",
  multiDraw: "WEBGL_multi_draw"
});

function safeParameter(gl, parameter) {
  try {
    return parameter === null || parameter === undefined ? null : gl.getParameter(parameter);
  } catch {
    return null;
  }
}

export function describeWebGLCapabilities(gl, rendererCapabilities = {}) {
  if (!gl || typeof gl.getParameter !== "function" ||
      typeof gl.getExtension !== "function") {
    throw new TypeError("WebGL capability discovery requires a WebGL context.");
  }
  const extensions = {};
  for (const [key, name] of Object.entries(EXTENSIONS)) {
    extensions[key] = Boolean(gl.getExtension(name));
  }

  const maxAnisotropy = extensions.anisotropicFiltering
    ? safeParameter(
      gl,
      gl.getExtension(EXTENSIONS.anisotropicFiltering).MAX_TEXTURE_MAX_ANISOTROPY_EXT
    )
    : 1;

  return Object.freeze({
    api: "WebGL 2",
    backend: "Three.js WebGLRenderer",
    isWebGL2: rendererCapabilities.isWebGL2 === true,
    precision: rendererCapabilities.precision || "unknown",
    maxTextureSize: safeParameter(gl, gl.MAX_TEXTURE_SIZE),
    maxCubeMapSize: safeParameter(gl, gl.MAX_CUBE_MAP_TEXTURE_SIZE),
    maxRenderBufferSize: safeParameter(gl, gl.MAX_RENDERBUFFER_SIZE),
    maxVertexAttributes: safeParameter(gl, gl.MAX_VERTEX_ATTRIBS),
    maxVaryingVectors: safeParameter(gl, gl.MAX_VARYING_VECTORS),
    maxFragmentTextureUnits: safeParameter(gl, gl.MAX_TEXTURE_IMAGE_UNITS),
    maxCombinedTextureUnits: safeParameter(gl, gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS),
    maxVertexTextureUnits: safeParameter(gl, gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS),
    maxSamples: safeParameter(gl, gl.MAX_SAMPLES),
    maxAnisotropy: Number.isFinite(maxAnisotropy) ? maxAnisotropy : 1,
    extensions: Object.freeze(extensions)
  });
}
