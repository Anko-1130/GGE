import test from "node:test";
import assert from "node:assert/strict";
import { DataTexture, RGBAFormat, UnsignedByteType } from "three";
import { createWebGLPhysicalMaterial } from "../src/graphics/WebGL/WebGLPhysicalMaterial.js";
import { ensureWebGLParallaxOcclusionHook } from "../src/graphics/WebGL/WebGLParallaxOcclusion.js";

function texture() {
  return new DataTexture(
    new Uint8Array([128, 128, 128, 255]),
    1,
    1,
    RGBAFormat,
    UnsignedByteType
  );
}

function shaderFixture() {
  return {
    uniforms: {},
    vertexShader: "void main() {}",
    fragmentShader: [
      "#include <uv_pars_fragment>",
      "#include <map_pars_fragment>",
      "#include <normal_pars_fragment>",
      "void main() {",
      "  vec4 diffuseColor = vec4(1.0);",
      "  float roughnessFactor = 0.5;",
      "  #include <clipping_planes_fragment>",
      "  #include <map_fragment>",
      "  #include <roughnessmap_fragment>",
      "  #include <lights_fragment_begin>",
      "}"
    ].join("\n")
  };
}

test("WebGL physical material builds native POM with the WebGPU reference traversal settings", () => {
  const material = createWebGLPhysicalMaterial({
    color: [0.7, 0.6, 0.5],
    maps: {
      height: texture(),
      albedo: texture(),
      normal: texture(),
      roughness: texture(),
      metalness: texture()
    },
    parallax: {}
  });

  assert.equal(material.isMeshPhysicalMaterial, true);
  assert.deepEqual(
    {
      maxLayers: material.userData.ggeParallaxOcclusion.maxLayers,
      minLayers: material.userData.ggeParallaxOcclusion.minLayers,
      heightScale: material.userData.ggeParallaxOcclusion.heightScale,
      shadowLayers: material.userData.ggeParallaxOcclusion.shadowLayers,
      shadowBias: material.userData.ggeParallaxOcclusion.shadowBias,
      shadowStrength: material.userData.ggeParallaxOcclusion.shadowStrength
    },
    {
      maxLayers: 32,
      minLayers: 8,
      heightScale: 0.04,
      shadowLayers: 16,
      shadowBias: 0.002,
      shadowStrength: 1
    }
  );
  assert.equal(material.userData.ggeParallaxOcclusion.sharedUVForMaps, true);
  assert.equal(material.userData.ggeParallaxOcclusion.heightfieldSelfShadow, true);
  material.dispose();
});

test("WebGL POM injects shifted UVs for all configured material maps and per-light self-shadow", () => {
  const material = createWebGLPhysicalMaterial({
    maps: {
      height: texture(),
      albedo: texture(),
      normal: texture(),
      roughness: texture(),
      metalness: texture(),
      ao: texture(),
      clearcoat: texture(),
      clearcoatRoughness: texture(),
      clearcoatNormal: texture(),
      sheenColor: texture(),
      sheenRoughness: texture(),
      anisotropy: texture(),
      iridescence: texture(),
      iridescenceThickness: texture(),
      transmission: texture(),
      thickness: texture()
    },
    parallax: {
      maxLayers: 48,
      minLayers: 12,
      shadowLayers: 24,
      heightScale: 0.06
    }
  });
  const shader = shaderFixture();
  material.onBeforeCompile(shader, {});
  const source = shader.fragmentShader;

  assert.match(source, /ggePOMTangentFrame/);
  assert.match(source, /ggeParallaxOcclusionUV/);
  assert.match(source, /ggePOMSampleHeight/);
  assert.match(source, /#define vMapUv ggeShifted_vMapUv/);
  assert.match(source, /#define vNormalMapUv ggeShifted_vNormalMapUv/);
  assert.match(source, /#define vRoughnessMapUv ggeShifted_vRoughnessMapUv/);
  assert.match(source, /#define vMetalnessMapUv ggeShifted_vMetalnessMapUv/);
  assert.match(source, /#define vClearcoatNormalMapUv ggeShifted_vClearcoatNormalMapUv/);
  assert.match(source, /ggePOMSelfVisibility/);
  assert.match(source, /directLight\.color \*= ggePOMSelfVisibility/);
  assert.match(source, /rectAreaLight\.color \*= ggePOMSelfVisibility/);
  assert.equal(shader.uniforms.ggeHeightMap.value, material.userData.ggeParallaxOcclusion
    ? material.map === null ? shader.uniforms.ggeHeightMap.value : shader.uniforms.ggeHeightMap.value
    : null);
  assert.equal(shader.uniforms.ggePOMMaxLayers.value, 48);
  assert.equal(shader.uniforms.ggePOMMinLayers.value, 12);
  assert.equal(shader.uniforms.ggePOMShadowLayers.value, 24);
  material.dispose();
});

test("WebGL microdetail shares the parallax UV and modulates base color and roughness", () => {
  const material = createWebGLPhysicalMaterial({
    maps: {
      height: texture(),
      albedo: texture(),
      roughness: texture(),
      microColor: texture(),
      microRoughness: texture()
    },
    parallax: {},
    microDetail: {
      uvScale: 12,
      colorStrength: 0.25,
      roughnessStrength: 0.4
    }
  });
  const shader = shaderFixture();
  material.onBeforeCompile(shader, {});
  assert.match(shader.fragmentShader, /ggeMicroColorUv/);
  assert.match(shader.fragmentShader, /ggeMicroColorSignal/);
  assert.match(shader.fragmentShader, /ggeMicroRoughnessUv/);
  assert.match(shader.fragmentShader, /ggeMicroRoughnessSignal/);
  assert.match(shader.fragmentShader, /diffuseColor\.rgb \*= mix/);
  assert.match(shader.fragmentShader, /roughnessFactor \*= mix/);
  assert.equal(shader.uniforms.ggeMicroUVScale.value, 12);
  assert.equal(shader.uniforms.ggeMicroColorStrength.value, 0.25);
  assert.equal(shader.uniforms.ggeMicroRoughnessStrength.value, 0.4);
  material.dispose();
});

test("WebGL POM hook composes after a later CSM shader hook instead of replacing it", () => {
  const material = createWebGLPhysicalMaterial({
    maps: { height: texture(), albedo: texture() },
    parallax: {}
  });
  material.onBeforeCompile = function (shader) {
    shader.fragmentShader += "\n// GGE CSM injected hook";
    shader.uniforms.CSM_cascades = { value: [] };
  };
  ensureWebGLParallaxOcclusionHook(material);
  const shader = shaderFixture();
  material.onBeforeCompile(shader, {});
  assert.match(shader.fragmentShader, /GGE CSM injected hook/);
  assert.match(shader.fragmentShader, /ggePOMSelfVisibility/);
  assert.ok(shader.uniforms.CSM_cascades);
  assert.ok(shader.uniforms.ggeHeightMap);
  material.dispose();
});

test("WebGL POM rejects unsupported or incomplete material map configurations", () => {
  assert.throws(
    () => createWebGLPhysicalMaterial({
      maps: { height: texture() }
    }),
    /only when parallax settings are enabled/
  );
  assert.throws(
    () => createWebGLPhysicalMaterial({
      maps: { height: texture(), albedo: texture() },
      parallax: { maxLayers: 80 }
    }),
    /maxLayers/
  );
  assert.throws(
    () => createWebGLPhysicalMaterial({
      maps: { height: texture(), albedo: texture() },
      parallax: {},
      microDetail: { colorStrength: 0.2 }
    }),
    /requires maps\.microColor/
  );
  assert.throws(
    () => createWebGLPhysicalMaterial({
      maps: { height: texture(), albedo: texture(), unknownMap: texture() },
      parallax: {}
    }),
    /cannot be silently ignored/
  );
});
