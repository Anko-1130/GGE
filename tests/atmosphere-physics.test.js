import test from "node:test";
import assert from "node:assert/strict";
import {
  createAtmosphereModel,
  evaluateOzoneDensity,
  integrateAtmosphereTransmittance
} from "../src/graphics/Environment/AtmosphereModel.js";
import {
  createSkyViewParameters,
  calculateSolarDirection,
  calculateMoonDirection
} from "../src/graphics/Environment/SkyViewConfig.js";

test("ozone profile is localized around the stratospheric peak", () => {
  assert.equal(evaluateOzoneDensity(25000), 1);
  assert.equal(evaluateOzoneDensity(10000), 0);
  assert.ok(evaluateOzoneDensity(20000) > 0);
  assert.throws(() => evaluateOzoneDensity(-1), /Ozone density/);
});

test("atmospheric transmittance includes wavelength-dependent ozone absorption", () => {
  const clear = createAtmosphereModel({
    rayleighScattering: [0, 0, 0],
    mieScattering: 0,
    mieAbsorption: 0,
    ozoneAbsorption: [0, 0, 0],
    integrationSteps: 96
  });
  const ozone = createAtmosphereModel({
    rayleighScattering: [0, 0, 0],
    mieScattering: 0,
    mieAbsorption: 0,
    integrationSteps: 96
  });
  const clearT = integrateAtmosphereTransmittance(clear, 1, 0);
  const ozoneT = integrateAtmosphereTransmittance(ozone, 1, 0);
  assert.ok(ozoneT.every((value, index) => value < clearT[index]));
  assert.ok(ozoneT.every(value => value > 0 && value < 1));
});

test("night-sky radiance controls are validated and immutable", () => {
  const parameters = createSkyViewParameters({
    moonPhase: 0.72,
    auroraIntensity: 2.4,
    lightPollution: 0.3,
    starIntensity: 1.5,
    galacticIntensity: 1.2,
    zodiacalIntensity: 0.08,
    timeSeconds: 5400
  });
  assert.equal(parameters.moonPhase, 0.72);
  assert.equal(parameters.auroraIntensity, 2.4);
  assert.equal(parameters.timeSeconds, 5400);
  assert.ok(Object.isFrozen(parameters));
  assert.throws(() => createSkyViewParameters({ auroraIntensity: 20 }), /auroraIntensity/);
});

test("solar and lunar directions remain normalized and lunar phase controls geometry", () => {
  const sun = calculateSolarDirection(18, 64, 355);
  const newMoon = calculateMoonDirection(sun, 0);
  const fullMoon = calculateMoonDirection(sun, 0.5);
  assert.ok(Math.abs(Math.hypot(...sun) - 1) < 1e-10);
  assert.ok(sun.every((value, index) => Math.abs(value - newMoon[index]) < 1e-10));
  assert.ok(sun.every((value, index) => Math.abs(value + fullMoon[index]) < 1e-10));
  assert.throws(() => calculateMoonDirection(sun, 1.1), /Moon phase/);
});


test("atmosphere disposal waits for queued LUT regeneration before releasing GPU resources", async () => {
  const { AtmosphereValidationPlugin } = await import("../src/graphics/Environment/AtmosphereValidationPlugin.js");
  const plugin = new AtmosphereValidationPlugin();
  let finishUpdate;
  let released = false;
  const updateQueue = new Promise(resolve => { finishUpdate = resolve; });
  const engine = {
    setAtmosphereParameters: () => {},
    setAtmosphereTimeOfDay: () => {},
    updateAtmosphereLighting: () => {},
    atmosphereParameters: {},
    atmosphereSkyViewLUT: {},
    atmosphereMultiScatteringLUT: {},
    atmosphereBackgroundTexture: {},
    atmosphereTransmittanceLUT: {},
    atmosphereDiffuseSH9: {},
    sampleAtmosphereRadiance: () => [1, 1, 1],
    sampleAtmosphereIrradiance: () => [1, 1, 1],
    atmosphereValidation: {}
  };
  const resource = { dispose() { released = true; } };
  plugin.engine = engine;
  plugin.updateQueue = updateQueue;
  plugin.backgroundTexture = resource;

  const disposing = plugin.dispose({ engine });
  assert.equal(plugin.disposed, true);
  assert.equal(released, false);
  await assert.rejects(plugin.setAtmosphereParameters({ timeSeconds: 10 }), /disposed/);

  finishUpdate();
  await disposing;
  assert.equal(released, true);
  assert.equal(plugin.engine, null);
  assert.equal(engine.atmosphereBackgroundTexture, null);
});
