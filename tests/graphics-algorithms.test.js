import test from "node:test";
import assert from "node:assert/strict";
import { calculateCascadeSplits } from "../src/graphics/Shadows/CascadeShadowConfig.js";
import { ProbeGrid } from "../src/graphics/GI/ProbeGrid.js";
import { TemporalHistory } from "../src/graphics/PostProcessing/TemporalHistory.js";
import { createTerrainClipmap } from "../src/graphics/Terrain/ClipmapLayout.js";
import { WindField } from "../src/graphics/Vegetation/WindField.js";
import { createHierarchicalStepSchedule } from "../src/graphics/Reflections/ReflectionConfig.js";

test("cascade splits are increasing and end exactly at far plane", () => {
  const splits = calculateCascadeSplits(0.1, 1000, 4, 0.7);
  assert.equal(splits.length, 4);
  assert.equal(splits.at(-1), 1000);
  assert.ok(splits.every((value, index) => index === 0 || value > splits[index - 1]));
});

test("probe grid maps indices and coordinates consistently", () => {
  const grid = new ProbeGrid({ dimensions: [4, 3, 2], spacing: 2, origin: [1, 2, 3] });
  assert.equal(grid.count, 24);
  assert.deepEqual(grid.getCoordinate(grid.getIndex(2, 1, 1)), [2, 1, 1]);
  assert.deepEqual(grid.getPosition(2, 1, 1), [5, 4, 5]);
});

test("temporal history invalidates after a viewport change", () => {
  const history = new TemporalHistory();
  assert.equal(history.beginFrame(1280, 720).historyValid, false);
  history.commit();
  assert.equal(history.beginFrame(1280, 720).historyValid, true);
  assert.equal(history.beginFrame(640, 480).historyValid, false);
});

test("terrain clipmap emits coarser rings without duplicating the inner patch", () => {
  const tiles = createTerrainClipmap({ levels: 3, resolution: 8 });
  assert.equal(tiles.length, 64 + 48 + 48);
  assert.ok(tiles.some((tile) => tile.lod === 2));
});

test("wind field normalizes its direction and produces finite displacement", () => {
  const wind = new WindField({ direction: [3, 4] });
  assert.ok(Math.abs(Math.hypot(...wind.direction) - 1) < 1e-12);
  assert.ok(Number.isFinite(wind.sample(10, -4, 3.5)));
  assert.equal(wind.toUniformArray(1).length, 8);
});

test("reflection step schedule increases monotonically", () => {
  const steps = createHierarchicalStepSchedule(16, 0.5);
  assert.ok(steps.every((value, index) => index === 0 || value > steps[index - 1]));
});
import { evaluateSH9Basis, SphericalHarmonics9 } from "../src/graphics/GI/SphericalHarmonics9.js";
import { ProbeAtlasLayout } from "../src/graphics/GI/ProbeAtlasLayout.js";
import { stabilizeCascadeCenter } from "../src/graphics/Shadows/CascadeShadowConfig.js";

test("SH9 basis is normalized and diffuse evaluation is finite", () => {
  const basis = evaluateSH9Basis([0, 0, 1]);
  assert.equal(basis.length, 9);
  assert.ok(Math.abs(basis[0] - 0.28209479177387814) < 1e-12);
  const sh = new SphericalHarmonics9();
  sh.addSample([0, 0, 1], [1, 0.5, 0.25], 1);
  assert.ok(sh.evaluateRadiance([0, 0, 1]).every(Number.isFinite));
  assert.equal(sh.toFloat32Array().length, 27);
});

test("probe atlas tiles include a border and stay within declared dimensions", () => {
  const atlas = new ProbeAtlasLayout(100, { resolution: 8, border: 2, maxTextureDimension: 1024 });
  const rect = atlas.getRect(99);
  assert.equal(rect.width, 12);
  assert.equal(rect.innerX, rect.x + 2);
  assert.ok(atlas.width <= 1024 && atlas.height <= 1024);
});

test("cascade center snaps to shadow texel increments", () => {
  const snapped = stabilizeCascadeCenter([0.123, -0.456], 10, 1024);
  const texel = 20 / 1024;
  assert.ok(Math.abs(snapped[0] / texel - Math.round(snapped[0] / texel)) < 1e-9);
  assert.ok(Math.abs(snapped[1] / texel - Math.round(snapped[1] / texel)) < 1e-9);
});

import { getDepthPyramidMipCount } from "../src/graphics/WebGPU/DepthPyramidMath.js";

test("depth pyramid mip count reaches the final 1x1 level", () => {
  assert.equal(getDepthPyramidMipCount(1920, 1080), 11);
  assert.equal(getDepthPyramidMipCount(1, 1), 1);
  assert.throws(() => getDepthPyramidMipCount(0, 100), /positive integers/);
});

import { ClusteredLightGrid } from "../src/graphics/Lighting/ClusteredLightGrid.js";

test("clustered light grid maps screen/depth coordinates to stable indices", () => {
  const grid = new ClusteredLightGrid({ width: 1920, height: 1080, tileSize: 16, depthSlices: 24, near: 0.1, far: 1000 });
  const index = grid.getClusterIndex(1919, 1079, 100);
  const [x, y, z] = grid.getClusterCoordinate(index);
  assert.equal(x, grid.columns - 1);
  assert.equal(y, grid.rows - 1);
  assert.ok(z >= 0 && z < grid.depthSlices);
  const [nearDepth, farDepth] = grid.getDepthBounds(z);
  assert.ok(nearDepth <= 100 && farDepth >= 100);
  assert.deepEqual(grid.getScreenBounds(x, y), [x * 16, y * 16, 1920, 1080]);
});

import { packLightClusterBounds } from "../src/graphics/Lighting/LightClusterBounds.js";

test("light cluster bounds pack into aligned eight-word GPU records", () => {
  const packed = packLightClusterBounds([
    { min: [0, 1, 2], max: [3, 4, 5] },
    { min: [1, 0, 0], max: [1, 0, 0] }
  ], [4, 5, 6]);
  assert.equal(packed.length, 16);
  assert.deepEqual([...packed.slice(0, 8)], [0, 1, 2, 0, 3, 4, 5, 0]);
  assert.throws(() => packLightClusterBounds([{ min: [0, 0, 0], max: [4, 0, 0] }], [4, 4, 4]), /outside/);
});

import { ProbeVolume, evaluateSH9Irradiance } from "../src/graphics/GI/ProbeVolume.js";

test("probe volume trilinearly blends valid SH coefficients", () => {
  const grid = new ProbeGrid({ origin: [0, 0, 0], spacing: 1, dimensions: [2, 2, 2] });
  const volume = new ProbeVolume(grid);
  const low = new Float32Array(27);
  const high = new Float32Array(27);
  low[0] = 1;
  high[0] = 3;
  volume.setProbe(0, 0, 0, low);
  volume.setProbe(1, 0, 0, high);
  const blended = volume.sampleCoefficients([0.5, 0, 0]);
  assert.ok(Math.abs(blended[0] - 2) < 1e-6);
  const irradiance = volume.sampleIrradiance([0.5, 0, 0], [0, 1, 0]);
  assert.ok(irradiance[0] > 0);
  assert.deepEqual(evaluateSH9Irradiance(new Float32Array(27), [0, 1, 0]), [0, 0, 0]);
});

test("probe volume ignores invalid probes and returns black without valid contributors", () => {
  const grid = new ProbeGrid({ dimensions: [2, 1, 1] });
  const volume = new ProbeVolume(grid);
  const coefficients = new Float32Array(27);
  coefficients[0] = 4;
  volume.setProbe(0, 0, 0, coefficients, 0);
  assert.equal(volume.sampleCoefficients([0, 0, 0]), null);
  assert.deepEqual(volume.sampleIrradiance([0, 0, 0], [0, 1, 0]), [0, 0, 0]);
});

import { PerspectiveCamera, WebGPUCoordinateSystem } from "three";
import { buildLightClusterBounds, projectViewSpaceSphereToClusters } from "../src/graphics/Lighting/LightClusterBounds.js";

test("view-space light spheres project into conservative cluster bounds", () => {
  const camera = new PerspectiveCamera(90, 16 / 9, 0.1, 100);
  camera.updateProjectionMatrix();
  const grid = new ClusteredLightGrid({ width: 1600, height: 900, tileSize: 100, depthSlices: 12, near: 0.1, far: 100 });
  const center = projectViewSpaceSphereToClusters([0, 0, -10], 1, camera, grid);
  assert.ok(center);
  assert.ok(center.min[0] <= 8 && center.max[0] >= 7);
  assert.ok(center.min[1] <= 4 && center.max[1] >= 4);
  assert.ok(center.min[2] <= center.max[2]);
});

test("light cluster projection handles near-plane overlap and rejects off-screen lights", () => {
  const camera = new PerspectiveCamera(70, 1, 0.1, 100);
  camera.updateProjectionMatrix();
  const grid = new ClusteredLightGrid({ width: 512, height: 512, tileSize: 64, depthSlices: 16, near: 0.1, far: 100 });
  const nearOverlap = projectViewSpaceSphereToClusters([0, 0, -0.12], 0.08, camera, grid);
  assert.deepEqual(nearOverlap.min.slice(0, 2), [0, 0]);
  assert.deepEqual(nearOverlap.max.slice(0, 2), [7, 7]);
  assert.equal(projectViewSpaceSphereToClusters([100, 0, -10], 0.25, camera, grid), null);
  assert.equal(projectViewSpaceSphereToClusters([0, 0, 10], 0.1, camera, grid), null);
});

test("light bound builder keeps source light indices after screen culling", () => {
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.updateProjectionMatrix();
  const grid = new ClusteredLightGrid({ width: 640, height: 640, tileSize: 80, depthSlices: 8, near: 0.1, far: 100 });
  const built = buildLightClusterBounds([
    { position: [0, 0, -5], radius: 1 },
    { position: [500, 0, -5], radius: 1 }
  ], camera, grid);
  assert.equal(built.count, 1);
  assert.deepEqual([...built.sourceIndices], [0]);
  assert.equal(built.bounds.length, 8);
});

import { TemporalCameraJitter, TemporalViewProjectionHistory } from "../src/graphics/PostProcessing/TemporalCameraState.js";

test("temporal camera jitter modifies projection for one frame and restores it exactly", () => {
  const camera = new PerspectiveCamera(55, 16 / 9, 0.1, 1000);
  camera.updateProjectionMatrix();
  const original = [...camera.projectionMatrix.elements];
  const history = new TemporalHistory({ sequenceLength: 8 });
  const jitter = new TemporalCameraJitter(history);

  const first = jitter.beginFrame(camera, 1280, 720);
  assert.equal(first.historyValid, false);
  assert.notDeepEqual([...camera.projectionMatrix.elements], original);
  jitter.endFrame();
  assert.deepEqual([...camera.projectionMatrix.elements], original);

  jitter.commitHistory();
  const second = jitter.beginFrame(camera, 1280, 720);
  assert.equal(second.historyValid, true);
  jitter.endFrame();

  const resized = jitter.beginFrame(camera, 640, 480);
  assert.equal(resized.historyValid, false);
  jitter.endFrame();
});

test("temporal view-projection history tracks prior camera transform", () => {
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  const history = new TemporalViewProjectionHistory();
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);
  const first = history.capture(camera, 640, 640);
  assert.equal(first.historyValid, false);
  camera.position.x = 1;
  const second = history.capture(camera, 640, 640);
  assert.equal(second.historyValid, true);
  assert.notDeepEqual([...second.current.elements], [...second.previous.elements]);
  history.reset();
  assert.equal(history.capture(camera, 640, 640).historyValid, false);
});

import { createSSRParameters } from "../src/graphics/Reflections/SSRConfig.js";

test("hierarchical SSR parameters enforce stable GPU work bounds", () => {
  assert.equal(createSSRParameters({ maxSteps: 128 }).maxSteps, 128);
  assert.throws(() => createSSRParameters({ maxSteps: 1 }), /maxSteps/);
  assert.throws(() => createSSRParameters({ roughnessCutoff: 0 }), /roughnessCutoff/);
  assert.throws(() => createSSRParameters({ stride: 0 }), /thickness and stride/);
});

import { fitDirectionalCascade, getFrustumSliceCorners } from "../src/graphics/Shadows/CascadeFitter.js";

test("cascade fitter encloses camera split corners and builds finite light matrices", () => {
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  camera.coordinateSystem = WebGPUCoordinateSystem;
  camera.position.set(2, 3, 4);
  camera.lookAt(0, 0, 0);
  camera.updateWorldMatrix(true, false);
  const corners = getFrustumSliceCorners(camera, 1, 35);
  assert.equal(corners.length, 8);
  const cascade = fitDirectionalCascade(camera, [0.3, -1, 0.2], 1, 35, { resolution: 1024 });
  assert.ok(cascade.radius > 0);
  assert.ok(cascade.far > cascade.near);
  assert.ok(cascade.lightViewProjectionMatrix.elements.every(Number.isFinite));
  for (const corner of cascade.corners) {
    const light = corner.clone().applyMatrix4(cascade.lightViewProjectionMatrix);
    assert.ok(Math.abs(light.x) <= 1.001);
    assert.ok(Math.abs(light.y) <= 1.001, `cascade y out of bounds: ${light.y}; extent=${cascade.extent}; texel=${cascade.worldUnitsPerTexel}`);
    assert.ok(light.z >= -0.001 && light.z <= 1.001);
  }
});

test("cascade fitter stabilizes sub-texel camera translations", () => {
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.updateWorldMatrix(true, false);
  const first = fitDirectionalCascade(camera, [0.2, -1, 0.1], 0.5, 20, { resolution: 512 });
  camera.position.x += first.worldUnitsPerTexel * 0.01;
  camera.updateWorldMatrix(true, false);
  const second = fitDirectionalCascade(camera, [0.2, -1, 0.1], 0.5, 20, { resolution: 512 });
  assert.deepEqual([...second.snappedCenter], [...first.snappedCenter]);
});

test("cascade fitter rejects invalid light and resolution settings", () => {
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  assert.throws(() => fitDirectionalCascade(camera, [0, 0, 0], 1, 10), /cannot be zero/);
  assert.throws(() => fitDirectionalCascade(camera, [0, -1, 0], 1, 10, { resolution: 500 }), /power of two/);
});

import { createVSMParameters, evaluateVSMVisibility } from "../src/graphics/Shadows/VSMConfig.js";

test("VSM Gaussian kernel is normalized, symmetric and bounded", () => {
  const config = createVSMParameters({ radius: 5, sigma: 2.1 });
  assert.ok(Math.abs(config.weights.reduce((sum, weight) => sum + weight, 0) - 1) < 1e-6);
  for (let offset = 1; offset <= config.radius; offset += 1) {
    assert.ok(Math.abs(config.weights[7 - offset] - config.weights[7 + offset]) < 1e-7);
  }
  assert.throws(() => createVSMParameters({ radius: 8 }), /radius/);
});

test("VSM visibility separates lit receivers and reduces light bleeding", () => {
  const moments = [0.4, 0.17];
  assert.equal(evaluateVSMVisibility(0.3, moments), 1);
  const visibility = evaluateVSMVisibility(0.8, moments, { minimumVariance: 0.00002, lightBleedReduction: 0.2 });
  assert.ok(visibility >= 0 && visibility <= 1);
  assert.ok(visibility < 1);
  assert.equal(evaluateVSMVisibility(0.8, [0.4, 0.16], { minimumVariance: 0.00002, lightBleedReduction: 0.5 }), 0);
});

import { isOccludedByHiZ, packOcclusionCandidates, selectHiZMipForBounds } from "../src/graphics/WebGPU/HiZOcclusionMath.js";

test("Hi-Z candidate packing preserves pixel bounds and float depth data", () => {
  const packed = packOcclusionCandidates([
    { minX: 4, minY: 5, maxX: 12, maxY: 18, closestDepth: 0.72, bias: 0.01 }
  ], { width: 64, height: 64 });
  const words = new Uint32Array(packed.buffer);
  const floats = new Float32Array(packed.buffer);
  assert.deepEqual([...words.slice(0, 4)], [4, 5, 12, 18]);
  assert.ok(Math.abs(floats[4] - 0.72) < 1e-6);
  assert.ok(Math.abs(floats[5] - 0.01) < 1e-7);
  assert.throws(() => packOcclusionCandidates([{ minX: 0, minY: 0, maxX: 64, maxY: 1, closestDepth: 0.5 }], { width: 64, height: 64 }), /invalid/);
});

test("Hi-Z mip selection bounds the per-candidate depth samples", () => {
  assert.equal(selectHiZMipForBounds(0, 0, 7, 7, 5), 0);
  assert.equal(selectHiZMipForBounds(0, 0, 127, 127, 8), 4);
});

test("Hi-Z occlusion is conservative across every tile covered by candidate bounds", () => {
  const levels = [
    { width: 128, height: 128, data: new Float32Array(128 * 128).fill(0.2) },
    { width: 64, height: 64, data: new Float32Array(64 * 64).fill(0.2) },
    { width: 32, height: 32, data: new Float32Array(32 * 32).fill(0.2) },
    { width: 16, height: 16, data: new Float32Array(16 * 16).fill(0.2) },
    { width: 8, height: 8, data: new Float32Array(8 * 8).fill(0.2) }
  ];
  const candidate = { minX: 1, minY: 1, maxX: 40, maxY: 40, closestDepth: 0.7, bias: 0.01 };
  assert.equal(isOccludedByHiZ(candidate, levels), true);
  levels[3].data[5 * 16 + 5] = 0.9;
  assert.equal(isOccludedByHiZ(candidate, levels), false);
  assert.equal(isOccludedByHiZ({ minX: 0, minY: 0, maxX: 127, maxY: 127, closestDepth: 1, bias: 0 }, levels), true);
});

import {
  createAtmosphereModel,
  distanceToAtmosphereBoundary,
  integrateAtmosphereTransmittance,
  rayIntersectsGroundBeforeAtmosphere
} from "../src/graphics/Environment/AtmosphereModel.js";

test("atmosphere transmittance decreases with optical path length", () => {
  const model = createAtmosphereModel();
  const highSun = integrateAtmosphereTransmittance(model, 1, 1000);
  const lowSun = integrateAtmosphereTransmittance(model, 0.15, 1000);
  assert.ok(highSun.every((value) => value >= 0 && value <= 1));
  assert.ok(lowSun.every((value, index) => value <= highSun[index]));
});

test("atmosphere ray intersection rejects ground-blocked directions", () => {
  const model = createAtmosphereModel();
  const distance = distanceToAtmosphereBoundary(model.groundRadius + 1000, -1, model.atmosphereRadius);
  assert.ok(distance > 0);
  assert.equal(rayIntersectsGroundBeforeAtmosphere(model, model.groundRadius + 1000, -1, distance), true);
  assert.deepEqual(integrateAtmosphereTransmittance(model, -1, 1000), [0, 0, 0]);
  assert.equal(rayIntersectsGroundBeforeAtmosphere(model, model.groundRadius + 1000, 1, distance), false);
});

test("atmosphere model rejects physically invalid scale heights and scattering", () => {
  assert.throws(() => createAtmosphereModel({ rayleighScaleHeight: 0 }), /invalid/);
  assert.throws(() => createAtmosphereModel({ rayleighScattering: [-1, 0, 0] }), /non-negative/);
});

import { createSkyViewParameters } from "../src/graphics/Environment/SkyViewConfig.js";

test("sky view parameters normalize the sun direction and bound integration work", () => {
  const config = createSkyViewParameters({ sunDirection: [0, 3, 4], integrationSteps: 96 });
  assert.deepEqual(config.sunDirection, [0, 0.6, 0.8]);
  assert.equal(config.integrationSteps, 96);
  assert.throws(() => createSkyViewParameters({ sunDirection: [0, 0, 0] }), /cannot be zero/);
  assert.throws(() => createSkyViewParameters({ integrationSteps: 300 }), /integrationSteps/);
});

import { getSkyViewDirectionFromEquirectangularUV } from "../src/graphics/Environment/SkyViewConfig.js";

test("equirectangular sky-view directions cover zenith, horizon and nadir", () => {
  const zenith = getSkyViewDirectionFromEquirectangularUV(0.5, 0);
  const horizon = getSkyViewDirectionFromEquirectangularUV(0.5, 0.5);
  const nadir = getSkyViewDirectionFromEquirectangularUV(0.5, 1);
  assert.ok(Math.abs(zenith[1] - 1) < 1e-12);
  assert.ok(Math.abs(horizon[1]) < 1e-12);
  assert.ok(Math.abs(nadir[1] + 1) < 1e-12);
  const seamA = getSkyViewDirectionFromEquirectangularUV(0, 0.5);
  const seamB = getSkyViewDirectionFromEquirectangularUV(1, 0.5);
  seamA.forEach((value, index) => assert.ok(Math.abs(value - seamB[index]) < 1e-12));
  assert.throws(() => getSkyViewDirectionFromEquirectangularUV(0.5, 1.1), /UV coordinates/);
});

import { createTerrainClipmapGroup, createTerrainTileGeometry } from "../src/graphics/Terrain/TerrainTileGeometry.js";
import { MeshStandardMaterial } from "three";

test("terrain tile geometry creates an upward-facing indexed grid and four skirts", () => {
  const tile = { x: -16, z: 8, tileSize: 16, resolution: 4, lod: 1 };
  const geometry = createTerrainTileGeometry(tile, {
    heightAt: (x, z) => Math.sin(x * 0.1) * Math.cos(z * 0.1),
    skirtDepth: 2
  });
  assert.equal(geometry.userData.terrainTile.surfaceVertexCount, 25);
  assert.equal(geometry.userData.terrainTile.vertexCount, 65);
  assert.equal(geometry.userData.terrainTile.triangleCount, 64);
  assert.equal(geometry.getAttribute("position").count, 65);
  assert.equal(geometry.index.count, 192);
  assert.ok(geometry.getAttribute("normal").getY(12) > 0.9);
  assert.equal(geometry.boundingBox.min.x, -16);
  assert.equal(geometry.boundingBox.max.x, 0);
  assert.ok(geometry.boundingBox.min.y < -1.5);
  geometry.dispose();
});

test("terrain clipmap group creates named shadow-ready tile meshes", () => {
  const material = new MeshStandardMaterial();
  const tiles = [
    { x: 0, z: 0, tileSize: 8, resolution: 4, lod: 0 },
    { x: 8, z: 0, tileSize: 16, resolution: 4, lod: 1 }
  ];
  const group = createTerrainClipmapGroup(tiles, material, { skirtDepth: 1 });
  assert.equal(group.children.length, 2);
  assert.equal(group.userData.tileCount, 2);
  assert.equal(group.children[0].castShadow, true);
  assert.equal(group.children[0].receiveShadow, true);
  assert.match(group.children[1].name, /LOD 1/);
  group.children.forEach((mesh) => mesh.geometry.dispose());
  material.dispose();
});

test("terrain tile geometry rejects invalid dimensions and non-finite heights", () => {
  const tile = { x: 0, z: 0, tileSize: 8, resolution: 4 };
  assert.throws(() => createTerrainTileGeometry(tile, { resolution: 1 }), /resolution/);
  assert.throws(() => createTerrainTileGeometry({ ...tile, tileSize: 0 }), /tileSize/);
  assert.throws(() => createTerrainTileGeometry(tile, { heightAt: () => Number.NaN }), /non-finite/);
  assert.throws(() => createTerrainTileGeometry(tile, { skirtDepth: 0 }), /skirtDepth/);
});

import { calculateSolarDirection, createSkyViewParameters } from "../src/graphics/Environment/SkyViewConfig.js";

test("solar ephemeris returns normalized day-night directions in east-up-north coordinates", () => {
  const noon = calculateSolarDirection(12, 35.68, 172);
  const midnight = calculateSolarDirection(0, 35.68, 172);
  const morning = calculateSolarDirection(6, 35.68, 172);
  assert.ok(Math.abs(Math.hypot(...noon) - 1) < 1e-12);
  assert.ok(noon[1] > 0.9);
  assert.ok(midnight[1] < -0.2);
  assert.ok(morning[0] > 0.9);
  assert.ok(Math.abs(Math.hypot(...midnight) - 1) < 1e-12);
  assert.throws(() => calculateSolarDirection(24), /Time of day/);
  assert.throws(() => calculateSolarDirection(12, 100), /Latitude/);
});

test("sky view parameters validate physical ground albedo", () => {
  assert.equal(createSkyViewParameters({ groundAlbedo: 0.25 }).groundAlbedo, 0.25);
  assert.throws(() => createSkyViewParameters({ groundAlbedo: 1.1 }), /Ground albedo/);
});
