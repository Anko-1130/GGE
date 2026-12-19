import test from "node:test";
import assert from "node:assert/strict";
import {
  createReservoir,
  updateReservoir,
  mergeReservoir,
  capReservoirMultiplicity,
  finalizeReservoir
} from "../src/graphics/GI/ReservoirSampling.js";
import {
  FroxelGrid,
  evaluateHenyeyGreenstein,
  beerLambertTransmittance,
  integrateHomogeneousMediumSegment,
  compositeMediumSegment,
  packFroxelSourceRecords,
  packFroxelMediumRecords,
  packFroxelLightRecords
} from "../src/graphics/Volumetrics/FroxelMath.js";
import {
  createPhysicalCameraModel,
  evaluateAiryPSF,
  createChromaticAiryPSFKernel
} from "../src/graphics/Optics/PhysicalCameraModel.js";
import {
  RESTIR_CANDIDATE_STRIDE_BYTES,
  RESTIR_PIXEL_RANGE_STRIDE_BYTES,
  packRestirCandidates,
  packRestirPixelRanges
} from "../src/graphics/WebGPU/RestirReservoirLayout.js";

test("reservoir weighted selection accumulates candidate multiplicity and normalization", () => {
  const reservoir = createReservoir();
  updateReservoir(reservoir, "first", 1, 0.5, 1, 0);
  updateReservoir(reservoir, "second", 3, 0.75, 1, 0.5);
  assert.equal(reservoir.sample, "second");
  assert.equal(reservoir.weightSum, 4);
  assert.equal(reservoir.sampleCount, 2);
  assert.equal(reservoir.targetPdf, 0.75);
  const result = finalizeReservoir(reservoir);
  assert.equal(result.normalization, 4 / (2 * 0.75));
});

test("reservoir reuse reevaluates target density and represents source multiplicity", () => {
  const source = createReservoir();
  updateReservoir(source, 42, 8, 2, 4, 0);
  const destination = createReservoir();
  mergeReservoir(destination, source, 0.5, 0);
  assert.equal(destination.sample, 42);
  assert.equal(destination.weightSum, 2);
  assert.equal(destination.sampleCount, 4);
  assert.equal(destination.targetPdf, 0.5);
  assert.equal(finalizeReservoir(destination).normalization, 1);
});

test("reservoir multiplicity cap preserves W over M", () => {
  const reservoir = { sample: "x", weightSum: 120, sampleCount: 12, targetPdf: 3 };
  capReservoirMultiplicity(reservoir, 4);
  assert.equal(reservoir.sampleCount, 4);
  assert.equal(reservoir.weightSum, 40);
  assert.equal(reservoir.weightSum / reservoir.sampleCount, 10);
});

test("reservoirs handle zero-weight candidates and reject invalid inputs", () => {
  const reservoir = createReservoir();
  updateReservoir(reservoir, "zero", 0, 1, 1, 0.5);
  assert.equal(reservoir.sample, null);
  assert.equal(finalizeReservoir(reservoir), null);
  assert.throws(() => updateReservoir(reservoir, "x", -1, 1, 1, 0.5), /non-negative/);
  assert.throws(() => updateReservoir(reservoir, "x", 1, 1, 1, 1), /\[0, 1\)/);
  const unchanged = createReservoir();
  assert.strictEqual(
    mergeReservoir(unchanged, { sample: "x", weightSum: 1, sampleCount: 1, targetPdf: 0 }, 1),
    unchanged
  );
  assert.equal(unchanged.weightSum, 0);
});

test("froxel grid maps pixels and logarithmic depth into reversible coordinates", () => {
  const grid = new FroxelGrid({ width: 1920, height: 1080, tileSize: 8, depthSlices: 64, near: 0.1, far: 1000 });
  const index = grid.getClusterIndex(1919, 1079, 120);
  const [x, y, z] = grid.getCoordinate(index);
  assert.equal(x, grid.columns - 1);
  assert.equal(y, grid.rows - 1);
  const [near, far] = grid.getDepthBounds(z);
  assert.ok(near <= 120 && far >= 120);
  assert.equal(grid.getDepthSlice(1000), 63);
  assert.throws(() => grid.getClusterIndex(1920, 0, 1), /outside/);
});

test("Henyey-Greenstein phase is normalized at isotropic scattering and responds to anisotropy", () => {
  const isotropic = evaluateHenyeyGreenstein(0.25, 0);
  assert.ok(Math.abs(isotropic - 1 / (4 * Math.PI)) < 1e-12);
  assert.ok(evaluateHenyeyGreenstein(1, 0.7) > evaluateHenyeyGreenstein(-1, 0.7));
  assert.throws(() => evaluateHenyeyGreenstein(1.1, 0), /cosine/);
});

test("Beer-Lambert transmittance is bounded and decreases with extinction distance", () => {
  assert.equal(beerLambertTransmittance(0, 10), 1);
  assert.ok(beerLambertTransmittance(0.5, 10) < beerLambertTransmittance(0.5, 2));
  assert.ok(beerLambertTransmittance(100, 100) >= 0);
});

test("homogeneous medium integration composes radiance front-to-back", () => {
  const nearSegment = integrateHomogeneousMediumSegment([2, 1, 0.5], 0.2, 3);
  const farSegment = integrateHomogeneousMediumSegment([1, 1, 1], 0.1, 4);
  const result = compositeMediumSegment([0, 0, 0], 1, nearSegment);
  const complete = compositeMediumSegment(result.radiance, result.transmittance, farSegment);
  assert.ok(result.transmittance < 1 && result.transmittance > 0);
  assert.ok(complete.radiance.every((value) => value > 0));
  assert.ok(complete.transmittance < result.transmittance);
  const noExtinction = integrateHomogeneousMediumSegment([1, 2, 3], 0, 2);
  assert.deepEqual([...noExtinction.inScattering], [2, 4, 6]);
  assert.equal(noExtinction.transmittance, 1);
});

test("physical camera computes depth of field, circle of confusion and diffraction", () => {
  const camera = createPhysicalCameraModel({
    focalLengthMm: 50,
    focusDistanceMeters: 5,
    fNumber: 2,
    sensorHeightMm: 24,
    imageHeightPixels: 1080,
    apertureBlades: 9,
    anamorphicSqueeze: 1.5
  });
  assert.equal(camera.circleOfConfusionPixels(5), 0);
  assert.ok(camera.circleOfConfusionPixels(2) > 0);
  assert.ok(camera.circleOfConfusionPixels(Infinity) > 0);
  assert.ok(camera.depthOfField.nearMeters < 5);
  assert.ok(camera.depthOfField.farMeters > 5);
  assert.ok(Math.abs(camera.airyDiskDiameterMicrometers(550) - 2.684) < 1e-12);
});

test("physical camera rejects impossible optical configuration and distances", () => {
  assert.throws(() => createPhysicalCameraModel({ focalLengthMm: 50, focusDistanceMeters: 0.01 }), /greater than focal length/);
  const camera = createPhysicalCameraModel();
  assert.throws(() => camera.circleOfConfusionPixels(0), /positive/);
  assert.throws(() => camera.airyDiskDiameterMicrometers(-1), /Wavelength/);
});

test("ReSTIR GPU input packing uses documented 32-byte records", () => {
  const candidates = packRestirCandidates([
    { sampleId: 4, targetPdf: 0.8, proposalPdf: 0.2 },
    {
      sampleId: 12,
      reused: true,
      targetPdf: 0.5,
      sourceTargetPdf: 0.25,
      sourceWeightSum: 2,
      sourceSampleCount: 6
    }
  ]);
  assert.equal(candidates.byteLength, 2 * RESTIR_CANDIDATE_STRIDE_BYTES);
  assert.deepEqual([...candidates.slice(0, 8)], [4, 2, 0x3f4ccccd, 0x3e4ccccd, 0, 0, 0, 0]);
  assert.equal(candidates[9], 3);
  assert.equal(new Float32Array(candidates.buffer)[10], 0.5);
  assert.equal(new Float32Array(candidates.buffer)[11], 0);
});

test("ReSTIR pixel ranges validate and pack 8-byte offset/count pairs", () => {
  const ranges = packRestirPixelRanges([{ offset: 0, count: 2 }, { offset: 2, count: 0 }], 2);
  assert.equal(ranges.byteLength, 2 * RESTIR_PIXEL_RANGE_STRIDE_BYTES);
  assert.deepEqual([...ranges], [0, 2, 2, 0]);
  assert.throws(() => packRestirPixelRanges([{ offset: 1, count: 2 }], 2), /outside/);
  assert.throws(() => packRestirCandidates([{ sampleId: 0, targetPdf: 1, proposalPdf: 0 }]), /proposalPdf/);
});


test("froxel source records pack one scene-linear in-scattering and extinction vec4 per cell", () => {
  const packed = packFroxelSourceRecords([
    { sourceRadiance: [1, 2, 3], extinctionCoefficient: 0.2 },
    { sourceRadiance: [0, 0.5, 1], extinctionCoefficient: 0 }
  ], 2);
  assert.deepEqual([...packed.slice(0, 3)], [1, 2, 3]);
  assert.ok(Math.abs(packed[3] - 0.2) < 1e-7);
  assert.deepEqual([...packed.slice(4)], [0, 0.5, 1, 0]);
  assert.throws(() => packFroxelSourceRecords([
    { sourceRadiance: [1, 2], extinctionCoefficient: 0.2 }
  ]), /RGB triplet/);
  assert.throws(() => packFroxelSourceRecords([
    { sourceRadiance: [1, 2, 3], extinctionCoefficient: -0.1 }
  ]), /extinction/);
  assert.throws(() => packFroxelSourceRecords([], 1), /count/);
});


test("Airy diffraction PSF has a unit central peak and a first zero at the theoretical radius", () => {
  const camera = createPhysicalCameraModel({
    focalLengthMm: 50,
    focusDistanceMeters: 5,
    fNumber: 2.8,
    sensorHeightMm: 24,
    imageHeightPixels: 1080
  });
  const airyRadius = camera.airyDiskDiameterPixels(550) * 0.5;
  assert.equal(evaluateAiryPSF(0, airyRadius), 1);
  assert.ok(evaluateAiryPSF(airyRadius, airyRadius) < 1e-8);
  assert.ok(evaluateAiryPSF(airyRadius * 1.5, airyRadius) >= 0);
  assert.ok(camera.airyDiskDiameterPixels(650) > camera.airyDiskDiameterPixels(450));
});

test("chromatic Airy PSF kernel is normalized independently for RGB wavelengths", () => {
  const camera = createPhysicalCameraModel({
    focalLengthMm: 85,
    focusDistanceMeters: 3,
    fNumber: 1.4,
    sensorHeightMm: 24,
    imageHeightPixels: 2160
  });
  const kernel = createChromaticAiryPSFKernel(camera, {
    wavelengthsNm: [650, 550, 450],
    extentInAiryRadii: 4,
    maxRadiusPixels: 16
  });
  assert.equal(kernel.strideBytes, 24);
  assert.equal(kernel.records.byteLength, kernel.sampleCount * 24);
  assert.equal(kernel.sampleCount, (kernel.radiusPixels * 2 + 1) ** 2);
  const sums = [0, 0, 0];
  for (let i = 0; i < kernel.sampleCount; i += 1) {
    const offset = i * 6;
    sums[0] += kernel.records[offset + 2];
    sums[1] += kernel.records[offset + 3];
    sums[2] += kernel.records[offset + 4];
  }
  for (const sum of sums) assert.ok(Math.abs(sum - 1) < 1e-6);
  assert.ok(kernel.airyRadiiPixels[0] > kernel.airyRadiiPixels[2]);
  assert.equal(kernel.truncated, false);
});

test("Airy PSF rejects invalid camera and kernel parameters", () => {
  assert.throws(() => evaluateAiryPSF(-1, 1), /radius/);
  assert.throws(() => evaluateAiryPSF(1, 0), /Airy radius/);
  const camera = createPhysicalCameraModel();
  assert.throws(() => createChromaticAiryPSFKernel(camera, { wavelengthsNm: [650, 550] }), /RGB/);
  assert.throws(() => createChromaticAiryPSFKernel(camera, { extentInAiryRadii: 0.5 }), /extent/);
  assert.throws(() => createChromaticAiryPSFKernel(camera, { maxRadiusPixels: 64 }), /maximum radius/);
});


test("froxel medium records pack scattering, extinction and anisotropy", () => {
  const packed = packFroxelMediumRecords([
    {
      worldPosition: [1, 2, 3],
      extinctionCoefficient: 0.4,
      scatteringCoefficient: [0.1, 0.2, 0.3],
      anisotropy: 0.65
    }
  ]);
  assert.equal(packed.byteLength, 32);
  assert.deepEqual([...packed], [1, 2, 3, 0.4, 0.1, 0.2, 0.3, 0.65].map(Math.fround));
  assert.throws(() => packFroxelMediumRecords([{
    worldPosition: [0, 0, 0],
    extinctionCoefficient: -1,
    scatteringCoefficient: [1, 1, 1]
  }]), /extinction/);
});

test("froxel directional, point and spot light layouts use 64-byte records", () => {
  const packed = packFroxelLightRecords([
    { type: "directional", direction: [0, -1, 0], radiance: [2, 1, 0.5] },
    { type: "point", position: [1, 2, 3], range: 20, radiance: [5, 4, 3] },
    {
      type: "spot",
      position: [0, 4, 0],
      direction: [0, -1, 0],
      range: 30,
      radiance: [10, 8, 6],
      innerConeCos: 0.95,
      outerConeCos: 0.8
    }
  ]);
  assert.equal(packed.byteLength, 3 * 64);
  assert.equal(packed[3], 0);
  assert.equal(packed[19], 1);
  assert.equal(packed[35], 2);
  assert.deepEqual([...packed.slice(4, 7)], [0, -1, 0]);
  assert.throws(() => packFroxelLightRecords([{ type: "area", direction: [0, 0, 1], radiance: [1, 1, 1] }]), /directional, point or spot/);
  assert.throws(() => packFroxelLightRecords([{ type: "point", direction: [0, 0, 1], radiance: [1, 1, 1] }]), /require a position/);
  assert.throws(() => packFroxelLightRecords([{ type: "spot", position: [0, 0, 0], direction: [0, 0, 1], radiance: [1, 1, 1], innerConeCos: 0.5, outerConeCos: 0.8 }]), /outer <= inner/);
});
