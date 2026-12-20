import test from "node:test";
import assert from "node:assert/strict";
import {
  detectGraphicsBackends,
  formatGraphicsBackendReport
} from "../src/core/Renderer/GraphicsBackendDetection.js";

function createDocument(contexts) {
  const probes = [];
  return {
    probes,
    createElement(name) {
      assert.equal(name, "canvas");
      const canvas = {
        getContext(contextName) {
          probes.push(contextName);
          const value = contexts[contextName];
          return typeof value === "function" ? value() : value || null;
        }
      };
      return canvas;
    }
  };
}

function makeContext({ webgl2 = false, extensions = [], maxSamples = 4, rgba16fSampleCounts = [4, 2] } = {}) {
  const ext = new Set(extensions);
  let lost = 0;
  const context = {
    VERSION: 1,
    SHADING_LANGUAGE_VERSION: 2,
    MAX_TEXTURE_SIZE: 3,
    MAX_SAMPLES: 4,
    RENDERBUFFER: 5,
    RGBA16F: 6,
    SAMPLES: 7,
    texStorage2D: webgl2 ? () => {} : undefined,
    createVertexArray: webgl2 ? () => ({}) : undefined,
    getParameter(parameter) {
      return parameter === 1 ? (webgl2 ? "WebGL 2.0" : "WebGL 1.0")
        : parameter === 2 ? (webgl2 ? "GLSL ES 3.00" : "GLSL ES 1.00")
        : parameter === 3 ? 8192
        : parameter === 4 ? maxSamples
        : null;
    },
    getInternalformatParameter(target, internalformat, pname) {
      assert.equal(target, 5);
      assert.equal(internalformat, 6);
      assert.equal(pname, 7);
      return new Int32Array(rgba16fSampleCounts);
    },
    getExtension(name) {
      if (name === "WEBGL_lose_context") {
        return { loseContext() { lost += 1; } };
      }
      return ext.has(name) ? {} : null;
    },
    get lostCount() { return lost; }
  };
  return context;
}

test("prefers WebGPU when an adapter is actually available", async () => {
  const documentObject = createDocument({
    webgl2: makeContext({ webgl2: true, extensions: ["EXT_color_buffer_float"] }),
    webgl: makeContext()
  });
  const report = await detectGraphicsBackends({
    navigatorObject: { gpu: { requestAdapter: async () => ({ features: new Set(["timestamp-query"]) }) } },
    documentObject
  });
  assert.equal(report.preferredBackend, "webgpu");
  assert.equal(report.webgpu.adapterAvailable, true);
  assert.equal(report.webgl2.engineCompatible, true);
  assert.equal(report.webgl1.available, true);
  assert.deepEqual(documentObject.probes, ["webgl2", "webgl"]);
});

test("selects WebGL 2 when WebGPU has no adapter and HDR requirements are met", async () => {
  const report = await detectGraphicsBackends({
    navigatorObject: { gpu: { requestAdapter: async () => null } },
    documentObject: createDocument({
      webgl2: makeContext({ webgl2: true, extensions: ["EXT_color_buffer_float"] }),
      webgl: makeContext()
    })
  });
  assert.equal(report.preferredBackend, "webgl2");
});

test("does not mistake a WebGL 1 context for WebGL 2", async () => {
  const report = await detectGraphicsBackends({
    navigatorObject: {},
    documentObject: createDocument({ webgl: makeContext() })
  });
  assert.equal(report.webgl1.available, true);
  assert.equal(report.webgl1.api, "WebGL 1");
  assert.equal(report.webgl2.available, false);
  assert.equal(report.preferredBackend, "unsupported");
  assert.equal(report.webgl1.reason, "webgl1-runtime-not-implemented");
});

test("rejects WebGL 2 without the HDR framebuffer extension or enough samples", async () => {
  const noFloat = await detectGraphicsBackends({
    navigatorObject: {},
    documentObject: createDocument({
      webgl2: makeContext({ webgl2: true, maxSamples: 8 }),
      webgl: null
    })
  });
  assert.equal(noFloat.webgl2.available, true);
  assert.equal(noFloat.webgl2.engineCompatible, false);

  const lowSamples = await detectGraphicsBackends({
    navigatorObject: {},
    documentObject: createDocument({
      webgl2: makeContext({ webgl2: true, extensions: ["EXT_color_buffer_float"], maxSamples: 2 }),
      webgl: null
    })
  });
  assert.equal(lowSamples.webgl2.engineCompatible, false);
});


test("requires the configured sample count for the actual RGBA16F renderbuffer format", async () => {
  const unsupported = await detectGraphicsBackends({
    navigatorObject: {},
    documentObject: createDocument({
      webgl2: makeContext({
        webgl2: true,
        extensions: ["EXT_color_buffer_float"],
        maxSamples: 8,
        rgba16fSampleCounts: [2]
      }),
      webgl: null
    })
  });
  assert.equal(unsupported.webgl2.available, true);
  assert.equal(unsupported.webgl2.maxSamples, 8);
  assert.deepEqual(unsupported.webgl2.rgba16fSampleCounts, [2]);
  assert.equal(unsupported.webgl2.engineCompatible, false);
  assert.equal(unsupported.webgl2.reason, "rgba16f-4x-msaa-unavailable");
  assert.equal(unsupported.preferredBackend, "unsupported");
});

test("reports the exact RGBA16F sample support in the capability summary", async () => {
  const report = await detectGraphicsBackends({
    navigatorObject: {},
    documentObject: createDocument({
      webgl2: makeContext({
        webgl2: true,
        extensions: ["EXT_color_buffer_float"],
        maxSamples: 8,
        rgba16fSampleCounts: [8, 4, 2]
      }),
      webgl: null
    })
  });
  assert.equal(report.webgl2.engineCompatible, true);
  assert.match(formatGraphicsBackendReport(report), /RGBA16F samples=\[8,4,2\]/);
});

test("releases temporary WebGL contexts after probing", async () => {
  const gl2 = makeContext({ webgl2: true, extensions: ["EXT_color_buffer_float"] });
  const gl1 = makeContext();
  await detectGraphicsBackends({
    navigatorObject: {},
    documentObject: createDocument({ webgl2: gl2, webgl: gl1 })
  });
  assert.equal(gl2.lostCount, 1);
  assert.equal(gl1.lostCount, 1);
});

test("formats an explicit three-backend support report", async () => {
  const report = await detectGraphicsBackends({
    navigatorObject: {},
    documentObject: createDocument({ webgl: makeContext() })
  });
  const text = formatGraphicsBackendReport(report);
  assert.match(text, /WebGPU: API unavailable, adapter unavailable/);
  assert.match(text, /WebGL 2: unavailable/);
  assert.match(text, /WebGL 1: available/);
});
