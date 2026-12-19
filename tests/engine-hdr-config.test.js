import test from "node:test";
import assert from "node:assert/strict";
import { Engine } from "../src/core/Engine.js";
import { ProbeGrid } from "../src/graphics/GI/ProbeGrid.js";

test("engine validates and retains HDR display configuration before GPU initialization", () => {
  const engine = new Engine({ viewport: {}, hdrOptions: { target: "p3", exposure: 1.25 } });
  assert.equal(engine.hdrOptions.target, "p3");
  assert.equal(engine.hdrOptions.exposure, 1.25);
  assert.equal(engine.hdrOptions.bloom.enabled, true);
});

test("engine merges HDR options without discarding existing bloom controls", () => {
  const engine = new Engine({ viewport: {}, hdrOptions: { target: "rec2020", bloom: { strength: 0.7, radius: 0.3 } } });
  const config = engine.setHDRPipelineOptions({ bloom: { threshold: 1.8 } });
  assert.equal(config.target, "rec2020");
  assert.equal(config.bloom.strength, 0.7);
  assert.equal(config.bloom.radius, 0.3);
  assert.equal(config.bloom.threshold, 1.8);
});

test("engine updates ACES exposure through a validated HDR setting", () => {
  const engine = new Engine({ viewport: {} });
  assert.equal(engine.setHDRExposure(1.6), 1.6);
  assert.equal(engine.hdrOptions.exposure, 1.6);
  assert.throws(() => engine.setHDRExposure(0), /HDR exposure/);
});

test("engine rejects unsupported HDR targets without changing its active configuration", () => {
  const engine = new Engine({ viewport: {}, hdrOptions: { target: "rec709" } });
  assert.throws(() => engine.setHDRPipelineOptions({ target: "unknown" }), /Unsupported ACES 2 display target/);
  assert.equal(engine.hdrOptions.target, "rec709");
});


test("engine prepares DDGI ray misses from the active atmosphere SH9 sampler", async () => {
  const engine = new Engine({ viewport: {} });
  engine.sampleAtmosphereRadiance = (direction) => [
    Math.max(0, direction[0] + 1),
    Math.max(0, direction[1] + 1),
    Math.max(0, direction[2] + 1)
  ];
  const observations = new Float32Array([
    0, 1, 0, 0, 0, 0, 0, 0
  ]);
  const uploaded = [];
  const updatePass = {
    async uploadObservations(data) {
      uploaded.push(new Float32Array(data));
    }
  };
  const prepared = await engine.uploadDDGIObservations(updatePass, observations, {
    missMask: new Uint8Array([1]),
    environmentMissMode: "sample"
  });
  assert.deepEqual([...prepared], [0, 1, 0, 1, 1, 2, 1, 1]);
  assert.deepEqual([...uploaded[0]], [...prepared]);
  const zeroed = await engine.uploadDDGIObservations(updatePass, observations, {
    missMask: new Uint8Array([1])
  });
  assert.deepEqual([...zeroed], [0, 1, 0, 1, 0, 0, 0, 1]);
  assert.deepEqual([...observations], [0, 1, 0, 0, 0, 0, 0, 0]);
  engine.sampleAtmosphereRadiance = null;
  assert.throws(() => engine.prepareDDGIObservations(observations, [1]), /unavailable/);
  engine.ddgiMaterialBridge.dispose();
});


test("engine runs DDGI observations through GPU update and publishes the final material volume", async () => {
  const engine = new Engine({ viewport: {} });
  engine.sampleAtmosphereRadiance = () => [0.2, 0.3, 0.4];
  const grid = new ProbeGrid({ dimensions: [1, 1, 1] });
  const observations = new Float32Array([0, 1, 0, 0.5, 1, 2, 3, 1]);
  const irradiance = new Float32Array(36);
  irradiance.set([1, 2, 3, 0]);
  const distanceMoments = new Float32Array(18);
  distanceMoments[0] = 1;
  distanceMoments[1] = 2;
  const probeStates = new Uint32Array(8);
  probeStates[4] = 1;
  const calls = [];
  const updatePass = {
    options: { probeCount: grid.count },
    async uploadObservations(data) { calls.push(["upload", [...data]]); },
    async update() { calls.push(["update"]); },
    async readback() {
      calls.push(["readback"]);
      return {
        irradiance: irradiance.buffer,
        distanceMoments: distanceMoments.buffer,
        probeStates: probeStates.buffer
      };
    }
  };
  const volume = await engine.updateDDGI(updatePass, grid, observations, { intensity: 0.8 });
  assert.equal(volume.grid, grid);
  assert.equal(engine.ddgiMaterialBridge.hasVolume, true);
  assert.equal(engine.ddgiMaterialBridge.visibilityEnabledUniform.value, 1);
  assert.deepEqual(calls.map(([name]) => name), ["upload", "update", "readback"]);
  assert.equal(engine.ddgiMaterialBridge.intensity, 0.8);
  engine.ddgiMaterialBridge.dispose();
});


test("engine exposes the ReSTIR pass factory only after WebGPU initialization", async () => {
  const engine = new Engine({ viewport: {} });
  await assert.rejects(engine.createRestirReservoirPass(), /Initialize GGE/);
  assert.equal(engine.restirReservoirPasses.size, 0);
  await engine.dispose();
});


test("engine exposes the froxel volume pass factory only after WebGPU initialization", async () => {
  const engine = new Engine({ viewport: {} });
  await assert.rejects(engine.createFroxelVolumePass({}), /Initialize GGE/);
  assert.equal(engine.froxelVolumePasses.size, 0);
  await engine.dispose();
});


test("engine exposes the software BVH ray-query factory only after WebGPU initialization", async () => {
  const engine = new Engine({ viewport: {} });
  await assert.rejects(engine.createSoftwareBVHRayQueryPass(), /Initialize GGE/);
  assert.equal(engine.softwareBVHRayQueryPasses.size, 0);
  await engine.dispose();
});


test("engine exposes the SDF ray-march factory only after WebGPU initialization", async () => {
  const engine = new Engine({ viewport: {} });
  await assert.rejects(engine.createSDFRayMarchPass(), /Initialize GGE/);
  assert.equal(engine.sdfRayMarchPasses.size, 0);
  await engine.dispose();
});


test("engine exposes the physical depth-of-field factory only after WebGPU initialization", async () => {
  const engine = new Engine({ viewport: {} });
  await assert.rejects(engine.createPhysicalDepthOfFieldPass({
    width: 640,
    height: 360
  }), /Initialize GGE/);
  assert.equal(engine.physicalDepthOfFieldPasses.size, 0);
  await engine.dispose();
});


test("engine exposes the Airy diffraction pass factory only after WebGPU initialization", async () => {
  const engine = new Engine({ viewport: {} });
  await assert.rejects(engine.createAiryDiffractionPass({
    width: 640,
    height: 360,
    kernel: {}
  }), /Initialize GGE/);
  assert.equal(engine.airyDiffractionPasses.size, 0);
  await engine.dispose();
});


test("engine exposes the froxel light-injection factory only after WebGPU initialization", async () => {
  const engine = new Engine({ viewport: {} });
  await assert.rejects(engine.createFroxelLightingInjectionPass({}), /Initialize GGE/);
  assert.equal(engine.froxelLightingInjectionPasses.size, 0);
  await engine.dispose();
});

test("engine exposes the scene TLAS ray-query factory only after WebGPU initialization", async () => {
  const engine = new Engine({ viewport: {} });
  await assert.rejects(engine.createSceneBVHRayQueryPass(), /Initialize GGE/);
  assert.equal(engine.sceneBVHRayQueryPasses.size, 0);
  await engine.dispose();
});

test("engine exposes an end-to-end ReSTIR DI pipeline factory before GPU initialization", async () => {
  const engine = new Engine({ viewport: {} });
  await assert.rejects(engine.createRestirDIPipeline(), /Initialize GGE/);
  assert.equal(engine.restirDIPipelines.size, 0);
  await engine.dispose();
});

test("engine merges nested physical optical options without losing existing camera controls", () => {
  const engine = new Engine({
    viewport: {},
    hdrOptions: {
      optics: {
        camera: { focalLengthMm: 85, fNumber: 1.8 },
        dof: { enabled: true, bokehScale: 1.2 }
      }
    }
  });
  const updated = engine.setHDRPipelineOptions({
    optics: {
      camera: { focusDistanceMeters: 3 },
      airy: { enabled: true, wavelengthsNm: [620, 530, 460] }
    }
  });
  assert.equal(updated.optics.camera.focalLengthMm, 85);
  assert.equal(updated.optics.camera.fNumber, 1.8);
  assert.equal(updated.optics.camera.focusDistanceMeters, 3);
  assert.equal(updated.optics.dof.enabled, true);
  assert.equal(updated.optics.dof.bokehScale, 1.2);
  assert.equal(updated.optics.airy.enabled, true);
  assert.deepEqual(updated.optics.airy.wavelengthsNm, [620, 530, 460]);
  engine.ddgiMaterialBridge.dispose();
});

test("engine exposes path tracing factories and rejects use before WebGPU initialization", async () => {
  const engine = new Engine({ viewport: {} });
  await assert.rejects(engine.createPathTracingPipeline(), /Initialize GGE/);
  await assert.rejects(engine.uploadSceneBVH({}), /Initialize GGE/);
  await assert.rejects(engine.uploadPathTracingMaterials([]), /Initialize GGE/);
  assert.equal(engine.pathTracingPipelines.size, 0);
  await engine.dispose();
});

test("engine exposes ReSTIR GI and PT factories and indirect lighting controls", async () => {
  const engine = new Engine({ viewport: {} });
  await assert.rejects(engine.createRestirGIPipeline(), /Initialize GGE/);
  await assert.rejects(engine.createRestirPTPipeline(), /Initialize GGE/);
  await assert.rejects(engine.updateRestirPath({}, {}), /Initialize GGE/);
  assert.equal(engine.restirPathPipelines.size, 0);
  assert.equal(engine.indirectLightingBindings.size, 0);
  await engine.dispose();
});
