import test from "node:test";
import assert from "node:assert/strict";
import { injectWebGLMotionVectorShader } from "../src/graphics/WebGL/WebGLMotionVectorPass.js";

test("WebGL motion vectors use previous object and camera transforms", () => {
  const shader = {
    uniforms: {},
    vertexShader: [
      "#include <common>",
      "void main() {",
      "  vec3 transformed = position;",
      "  #include <project_vertex>",
      "}"
    ].join("\n"),
    fragmentShader: [
      "#include <common>",
      "void main() {",
      "  #include <opaque_fragment>",
      "}"
    ].join("\n")
  };
  injectWebGLMotionVectorShader(shader);
  assert.match(shader.vertexShader, /ggePreviousViewProjection/);
  assert.match(shader.vertexShader, /ggePreviousModelMatrix/);
  assert.match(shader.vertexShader, /ggeCurrentClipPosition/);
  assert.match(shader.vertexShader, /ggePreviousClipPosition/);
  assert.match(shader.vertexShader, /vGGEPreviousClipPosition/);
  assert.match(shader.fragmentShader, /uGGEResolution/);
  assert.match(shader.fragmentShader, /currentNDC/);
  assert.match(shader.fragmentShader, /previousNDC/);
  assert.match(shader.fragmentShader, /vGGEPreviousClipPosition\\.xy \\/ vGGEPreviousClipPosition\\.w/);
  assert.match(shader.fragmentShader, /vGGEMotionValid/);
});

test("WebGL motion vector output is explicitly pixel-space and retains validity", () => {
  const shader = {
    uniforms: {},
    vertexShader: [
      "#include <common>",
      "void main() { vec3 transformed = position; #include <project_vertex> }"
    ].join("\n"),
    fragmentShader: [
      "#include <common>",
      "void main() { #include <opaque_fragment> }"
    ].join("\n")
  };
  injectWebGLMotionVectorShader(shader);
  assert.match(shader.fragmentShader, /gl_FragColor = vec4\(velocityPixels, 1\.0, 1\.0\)/);
  assert.match(shader.fragmentShader, /gl_FragColor = vec4\(0\.0\)/);
});
